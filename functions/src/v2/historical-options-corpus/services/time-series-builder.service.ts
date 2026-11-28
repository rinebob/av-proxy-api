import { getStorage } from 'firebase-admin/storage';

import { db } from '../../../firebase-admin-init';
import { createLogger } from '../../utils/utils';
import { GcsCorpusAdapter } from './gcs-corpus-adapter.service';
import { GcsTimeSeriesAdapter } from './gcs-time-series-adapter.service';
import { OptionsIndexWriter } from './options-index.writer';
import { ContractCatalogWriter } from './contract-catalog.writer';
import { TradingCalendarService } from './trading-calendar.service';
import { optionsCorpusBucket, optionsTimeSeriesBucket, type CorpusReadResult } from '../types';
import {
  parseStorageLine,
  toStorageLine,
  toStorageRecord,
  type TimeSeriesStorageRecord,
} from './time-series-contract.utils';
import { withRetries, isTransientGcsError, DEFAULT_IO_RETRY, type IoRetryOptions } from './gcs-retry';

export interface TimeSeriesBuilderDependencies {
  sourceGcs: GcsCorpusAdapter;
  targetGcs: GcsTimeSeriesAdapter;
  calendar: TradingCalendarService;
  logger: (message: string, meta?: Record<string, unknown>) => void;
  /** Optional index writer for maintaining the Firestore options file index. */
  indexWriter?: OptionsIndexWriter;
  /** Optional catalog writer for maintaining the Firestore ts-contracts subcollection. */
  catalogWriter?: ContractCatalogWriter;
  /** Number of trading days to accumulate in memory before flushing per-contract files. */
  chunkDays?: number;
  /** Maximum concurrent GCS writes when flushing a chunk. */
  writeConcurrency?: number;
  /** Number of raw corpus dates to prefetch ahead while processing the current chunk. */
  readConcurrency?: number;
  /**
   * Bounded retry for per-contract GCS I/O (Task #267). Transient failures
   * (socket hang up, 5xx) retry in place before counting a failedContracts —
   * the bug was that the first transient error dropped the observation
   * silently. Defaults: 3 attempts, 250ms base backoff.
   */
  ioRetry?: IoRetryOptions;
}

export interface TimeSeriesBuildReport {
  symbol: string;
  startDate: string;
  endDate: string;
  totalTradingDays: number;
  foundDates: number;
  missingDates: number;
  corruptDates: number;
  /** Number of successful per-chunk contract file writes (a contract may be flushed multiple times). */
  processedContracts: number;
  failedContracts: number;
  errors: Array<{ contractID: string; error: string }>;
  /**
   * When the build stopped early on a deadline, the first trading date that
   * was NOT processed — the caller should re-enqueue a task covering
   * [resumeDate, endDate]. Undefined when the range finished.
   */
  resumeDate?: string;
}

interface ContractAccumulator {
  contractID: string;
  symbol: string;
  expiration: string;
  type: string;
  strike: string;
  records: TimeSeriesStorageRecord[];
}

const DEFAULT_CHUNK_DAYS = 90;
const DEFAULT_WRITE_CONCURRENCY = 200;
const DEFAULT_READ_CONCURRENCY = 10;

/**
 * Builds per-contract historical options time series from the raw daily
 * GCS corpus. It processes one symbol at a time, accumulating observations
 * in date chunks and flushing merged JSONL files to the time-series bucket.
 *
 * The builder is idempotent: re-running the same date range merges new
 * observations with existing lines and deduplicates by date.
 */
export class TimeSeriesBuilderService {
  private readonly chunkDays: number;
  private readonly writeConcurrency: number;
  private readonly ioRetry: Required<IoRetryOptions>;

  constructor(private readonly deps: TimeSeriesBuilderDependencies) {
    this.chunkDays = deps.chunkDays ?? DEFAULT_CHUNK_DAYS;
    this.writeConcurrency = deps.writeConcurrency ?? DEFAULT_WRITE_CONCURRENCY;
    this.ioRetry = {
      maxAttempts: deps.ioRetry?.maxAttempts ?? DEFAULT_IO_RETRY.maxAttempts,
      baseDelayMs: deps.ioRetry?.baseDelayMs ?? DEFAULT_IO_RETRY.baseDelayMs,
    };
  }

  /**
   * Reads one raw chain snapshot with transient-error retry (Task #267).
   * `readItem` folds every failure — including transport errors — into a
   * `CORRUPT` result carrying the message in `reason`. When that reason is
   * transient, rethrowing through `withRetries` replays the read instead of
   * silently skipping the date (the same gap class #267 fixes one layer
   * down). Genuine corruption (checksum, schema) still returns CORRUPT
   * immediately.
   */
  private readSourceItem(symbol: string, date: string): Promise<CorpusReadResult> {
    return withRetries(async () => {
      const result = await this.deps.sourceGcs.readItem(symbol, date);
      if (result.status === 'CORRUPT' && isTransientGcsError(result.reason)) {
        throw new Error(result.reason);
      }
      return result;
    }, this.ioRetry);
  }

  async buildSymbol(
    symbol: string,
    startDate: string,
    endDate: string,
    contractID?: string,
    contractIDs?: Set<string>,
    options?: { deadlineMs?: number },
  ): Promise<TimeSeriesBuildReport> {
    const upperSymbol = symbol.toUpperCase();
    const targetContractID = contractID?.trim().toUpperCase() || undefined;
    const targetContractIDs = contractIDs
      ? new Set(Array.from(contractIDs).map((id) => id.trim().toUpperCase()))
      : undefined;
    const tradingDates = this.deps.calendar.getTradingDates(startDate, endDate);

    this.deps.logger('builder.symbol.start', {
      symbol: upperSymbol,
      startDate,
      endDate,
      totalTradingDays: tradingDates.length,
      chunkDays: this.chunkDays,
    });

    const report: TimeSeriesBuildReport = {
      symbol: upperSymbol,
      startDate,
      endDate,
      totalTradingDays: tradingDates.length,
      foundDates: 0,
      missingDates: 0,
      corruptDates: 0,
      processedContracts: 0,
      failedContracts: 0,
      errors: [],
    };

    let chunk = new Map<string, ContractAccumulator>();
    let datesInChunk = 0;

    const readConcurrency = this.deps.readConcurrency ?? DEFAULT_READ_CONCURRENCY;
    const readQueue: Promise<CorpusReadResult>[] = [];
    const datesToPreload = Math.min(readConcurrency, tradingDates.length);
    for (let i = 0; i < datesToPreload; i++) {
      readQueue.push(this.readSourceItem(upperSymbol, tradingDates[i]));
    }

    const deadlineMs = options?.deadlineMs;

    for (let i = 0; i < tradingDates.length; i++) {
      const date = tradingDates[i];

      if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
        report.resumeDate = date;
        break;
      }

      const nextRead = readQueue.shift();
      if (!nextRead) {
        break;
      }
      const readResult = await nextRead;

      const nextIdx = i + readConcurrency;
      if (nextIdx < tradingDates.length) {
        readQueue.push(this.readSourceItem(upperSymbol, tradingDates[nextIdx]));
      }

      if (readResult.status === 'NOT_FOUND') {
        report.missingDates += 1;
        continue;
      }

      if (readResult.status === 'CORRUPT') {
        report.corruptDates += 1;
        this.deps.logger('builder.date.corrupt', { symbol: upperSymbol, date, reason: readResult.reason });
        continue;
      }

      report.foundDates += 1;
      this.deps.logger('builder.date.found', {
        symbol: upperSymbol,
        date,
        contracts: readResult.response.data.length,
      });
      for (const contract of readResult.response.data) {
        if (!contract.contractID || !contract.date) {
          continue;
        }

        const currentContractID = contract.contractID.toUpperCase();
        if (targetContractIDs && !targetContractIDs.has(currentContractID)) {
          continue;
        }
        if (targetContractID && currentContractID !== targetContractID) {
          continue;
        }

        const record = toStorageRecord(contract);
        if (!record) {
          continue;
        }

        let accumulator = chunk.get(currentContractID);
        if (!accumulator) {
          accumulator = {
            contractID: currentContractID,
            symbol: upperSymbol,
            expiration: contract.expiration ?? '',
            type: contract.type ?? '',
            strike: contract.strike ?? '',
            records: [],
          };
          chunk.set(currentContractID, accumulator);
        }
        accumulator.records.push(record);
      }

      datesInChunk += 1;
      const isLastDate = i === tradingDates.length - 1;
      if (datesInChunk >= this.chunkDays || isLastDate) {
        await this.flushChunk(upperSymbol, chunk, report);
        chunk = new Map();
        datesInChunk = 0;
      }
    }

    // Reason: If the loop exits early (deadline break) or the last trading
    // date(s) are NOT_FOUND/CORRUPT (the `continue` skips the `isLastDate`
    // flush check), accumulated records would be trapped in memory. This
    // safety net ensures any residual chunk is always flushed.
    if (chunk.size > 0) {
      await this.flushChunk(upperSymbol, chunk, report);
      chunk = new Map();
    }

    this.deps.logger('builder.symbol.done', { symbol: upperSymbol, report });

    return report;
  }

  private async flushChunk(
    symbol: string,
    chunk: Map<string, ContractAccumulator>,
    report: TimeSeriesBuildReport,
  ): Promise<void> {
    const contractIDs = Array.from(chunk.keys());
    this.deps.logger('builder.flush.start', { symbol, contracts: contractIDs.length });

    const succeeded: string[] = [];
    // Process write batches sequentially to keep GCS concurrency bounded and avoid
    // memory spikes from launching every per-contract write at once.
    for (let i = 0; i < contractIDs.length; i += this.writeConcurrency) {
      const batch = contractIDs.slice(i, i + this.writeConcurrency);
      succeeded.push(...(await this.flushBatch(symbol, batch, chunk, report)));
    }

    // One aggregated index write set per chunk instead of per contract —
    // per-contract upserts were the dominant per-task cost and hammered the
    // same expiration/strike docs thousands of times.
    if (this.deps.indexWriter && succeeded.length > 0) {
      try {
        await this.deps.indexWriter.upsertContracts(symbol, succeeded);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.deps.logger('builder.index.upsert.error', { symbol, contracts: succeeded.length, error: message });
      }
    }

    this.deps.logger('builder.flush.done', { symbol, contracts: contractIDs.length });
  }

  private async flushBatch(
    symbol: string,
    batch: string[],
    chunk: Map<string, ContractAccumulator>,
    report: TimeSeriesBuildReport,
  ): Promise<string[]> {
    // Per-contract read isolation: a transient GCS read failure (socket hang
    // up at 200-wide concurrency) must fail only that contract — never treat
    // it as "no existing file" or the subsequent write would silently discard
    // the contract's stored history.
    const readResults = await Promise.all(
      batch.map((contractID) =>
        withRetries(() => this.deps.targetGcs.readLines(symbol, contractID), this.ioRetry).then(
          (lines) => ({ ok: true as const, lines }),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            report.failedContracts += 1;
            report.errors.push({ contractID, error: `read: ${message}` });
            this.deps.logger('builder.read.error', {
              symbol, contractID, error: message, attempts: this.ioRetry.maxAttempts,
            });
            return { ok: false as const };
          },
        ),
      ),
    );

    const batchSuccesses: string[] = [];
    const writePromises = batch.map((contractID, index) => {
      const accumulator = chunk.get(contractID);
      const read = readResults[index];
      if (!accumulator || !read.ok) {
        return Promise.resolve();
      }
      // NB: layered retries — the adapter's writeLines already retries
      // file.save 3× on a narrower transient list; this outer layer adds
      // coverage for the merged read and broader error classes (429, 5xx
      // envelopes, HTML LB pages). Worst case is bounded (outer × inner
      // attempts) and transient exhaustion lands in failedContracts.
      return withRetries(
        () => this.writeMerged(symbol, contractID, accumulator, read.lines),
        this.ioRetry,
      )
        .then((wrote) => {
          if (wrote) {
            batchSuccesses.push(contractID);
          }
        })
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          report.failedContracts += 1;
          report.errors.push({ contractID, error: message });
          this.deps.logger('builder.write.error', {
            symbol, contractID, error: message, attempts: this.ioRetry.maxAttempts,
          });
        });
    });

    await Promise.all(writePromises);
    report.processedContracts += batchSuccesses.length;
    return batchSuccesses;
  }

  /**
   * Merges the accumulator's new observations into the contract's JSONL file.
   * Returns false when nothing changed (all dates already present) — the
   * write, catalog, and index updates are skipped entirely so re-processing
   * a covered date costs a single GCS read per contract.
   */
  private async writeMerged(
    symbol: string,
    contractID: string,
    accumulator: ContractAccumulator,
    existingLines: string[] | undefined,
  ): Promise<boolean> {
    const existingRecords: TimeSeriesStorageRecord[] = [];
    for (const line of existingLines ?? []) {
      const record = parseStorageLine(line);
      if (record) {
        existingRecords.push(record);
      } else {
        this.deps.logger('builder.line.corrupt', {
          symbol,
          contractID,
          line: line.slice(0, 200),
        });
      }
    }

    const byDate = new Map<string, TimeSeriesStorageRecord>();
    for (const record of existingRecords) {
      byDate.set(record.d, record);
    }
    let added = 0;
    for (const record of accumulator.records) {
      if (!byDate.has(record.d)) {
        byDate.set(record.d, record);
        added += 1;
      }
    }

    if (added === 0) {
      return false;
    }

    const sorted = Array.from(byDate.values()).sort((a, b) => a.d.localeCompare(b.d));
    const lines = sorted.map(toStorageLine);

    const customMetadata: Record<string, string> = {
      symbol,
      contractID,
      expiration: accumulator.expiration,
      type: accumulator.type,
      strike: accumulator.strike,
      firstObserved: sorted[0]?.d ?? '',
      lastObserved: sorted[sorted.length - 1]?.d ?? '',
      observationCount: String(sorted.length),
      schemaVersion: 'v1',
    };

    await this.deps.targetGcs.writeLines(symbol, contractID, lines, customMetadata);

    if (this.deps.catalogWriter) {
      try {
        await this.deps.catalogWriter.upsertContractCatalog({
          symbol,
          contractId: contractID,
          firstObserved: sorted[0]?.d ?? '',
          lastObserved: sorted[sorted.length - 1]?.d ?? '',
          observationCount: sorted.length,
          latestRecord: sorted[sorted.length - 1],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.deps.logger('builder.catalog.upsert.error', { symbol, contractID, error: message });
      }
    }

    return true;
  }
}

export function createTimeSeriesBuilderService(
  sourceBucketName?: string,
  targetBucketName?: string,
): TimeSeriesBuilderService {
  const resolvedSource = sourceBucketName ?? optionsCorpusBucket();
  const resolvedTarget = targetBucketName ?? optionsTimeSeriesBucket();

  const logger = createLogger('time-series-builder');

  return new TimeSeriesBuilderService({
    sourceGcs: new GcsCorpusAdapter(getStorage().bucket(resolvedSource)),
    targetGcs: new GcsTimeSeriesAdapter(getStorage().bucket(resolvedTarget)),
    calendar: new TradingCalendarService(),
    logger: (message, meta) => logger.info(message, meta ?? {}),
    indexWriter: new OptionsIndexWriter(db),
    // Thousands of contracts per task — suppress the per-contract success log,
    // keep skip/error lines.
    catalogWriter: new ContractCatalogWriter(db, (m, meta) => {
      if (m === 'catalog.upsert') return;
      logger.info(m, meta ?? {});
    }),
  });
}
