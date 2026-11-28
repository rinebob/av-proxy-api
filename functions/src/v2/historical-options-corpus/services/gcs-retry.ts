/**
 * Bounded retry for transient GCS failures (Task #267).
 *
 * The ts-build worker's per-contract reads/writes fail transiently under
 * load (socket hang ups at 200-wide concurrency, GCS 5xx). Before this
 * helper those errors were recorded as dropped observations while the task
 * reported success — silent gaps that accumulated nightly until an ops
 * repair pass re-ran the whole range. Retrying in place heals the vast
 * majority of transient failures immediately; only persistent ones are
 * counted as failedContracts.
 *
 * Kept synchronous-call-shape agnostic: callers supply the attempt and the
 * classifier decides retryability. No timers outside the delay sleep —
 * inject baseDelayMs: 0 in tests for determinism.
 */
export interface IoRetryOptions {
  /** Total attempts including the first. Default 3. */
  maxAttempts?: number;
  /** First backoff delay; doubles per attempt. Default 250ms. */
  baseDelayMs?: number;
}

/** Retry configuration used when callers supply none (3 attempts, 250ms base). */
export const DEFAULT_IO_RETRY: Required<IoRetryOptions> = {
  maxAttempts: 3,
  baseDelayMs: 250,
};

const TRANSIENT_HTTP_CODES = new Set([408, 429, 500, 502, 503, 504]);

// Node/undici transport errors carry STRING codes, not HTTP statuses.
const TRANSIENT_ERR_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const TRANSIENT_PATTERNS = [
  'socket hang up',
  // 'request to <url> failed, reason: …' is the gaxios/undici transport
  // wrapper — it only wraps network-level failures. Prod logging can
  // truncate the message mid-URL before 'failed' appears, so match the
  // prefix alone (Task #267 prod triage: ~7% of real errors arrived this
  // way and classified permanent).
  'request to',
  'etimedout',
  'econnreset',
  'econnrefused',
  'eai_again',
  'enotfound',
  'service unavailable',
  'internal error',
  'temporarily unavailable',
  'deadline exceeded',
  'rate limit',
  'too many requests',
  // NB: no bare 'retryable' — it would also match "not retryable".
  // Google's front end serves raw HTML error pages only for LB/5xx
  // failures — 4xx API errors arrive as XML/JSON bodies instead.
  '<!doctype html',
];

/**
 * Whether an error from a GCS I/O call is worth retrying.
 *
 * Checks numeric HTTP status codes (408/429/5xx), node/undici string error
 * codes (ECONNRESET & friends), and message text. Prod log analysis showed
 * two extra shapes that only exist in the wild: fetch wrappers whose reason
 * was truncated (`… failed, reason: `), io wrappers with an empty reason
 * (`Read failed for <path>: `), and raw Google LB/5xx HTML error pages —
 * all transport failures, all transient. Permanent failures (403, invalid
 * argument, precondition, credentials) classify false and must NOT retry.
 */
export function isTransientGcsError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === 'number' && TRANSIENT_HTTP_CODES.has(code)) {
    return true;
  }
  if (typeof code === 'string' && TRANSIENT_ERR_CODES.has(code)) {
    return true;
  }
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (TRANSIENT_PATTERNS.some((p) => message.includes(p))) {
    return true;
  }
  // Prod logging truncates some fetch-level failures at 'reason: ' — the
  // wrapper is a transport error (socket/DNS/TLS) and transport failures
  // are retryable even when the reason string was lost. Permanent 4xx
  // failures arrive as status errors, not bare reason tails.
  if (/failed,\s*reason:\s*$/.test(message)) {
    return true;
  }
  // Same truncation in the io wrappers: 'Read|Write failed for <path>: '
  // with an empty reason is also a lost transport failure.
  return /^(read|write) failed for .+:\s*$/.test(message);
}

/**
 * Runs `fn` until it succeeds, a non-transient error occurs, or attempts
 * exhaust — whichever comes first. Backoff is exponential
 * (`baseDelayMs * 2^(attempt-1)`) with ±25% jitter so 200-wide concurrent
 * callers don't retry in lockstep. Only errors that
 * `isTransientGcsError` accepts are retried; everything else fails fast.
 */
export async function withRetries<T>(
  fn: () => Promise<T>,
  options: IoRetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_IO_RETRY.maxAttempts);
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_IO_RETRY.baseDelayMs;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt === maxAttempts || !isTransientGcsError(error)) {
        throw error;
      }
      const backoff = baseDelayMs * 2 ** (attempt - 1);
      const jittered = backoff * (0.75 + Math.random() * 0.5);
      await new Promise((resolve) => setTimeout(resolve, jittered));
    }
  }
  // Unreachable — the loop either returns or throws — but keeps tsc happy.
  throw new Error('withRetries exhausted');
}
