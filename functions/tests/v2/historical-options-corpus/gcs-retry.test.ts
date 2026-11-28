/**
 * Task #267: bounded retry for transient GCS failures in the ts-build worker.
 *
 * Per-contract read/write calls in the builder currently record the first
 * transient error as a dropped observation. withRetries retries only
 * transient failures (socket hang ups, 5xx, timeouts) and fails fast on
 * permanent ones — so a flaky contract self-heals in place instead of
 * leaving a gap for the repair pass to find weeks later.
 */
import {
  isTransientGcsError,
  withRetries,
} from '../../../src/v2/historical-options-corpus/services/gcs-retry';

describe('isTransientGcsError', () => {
  it.each([
    'socket hang up',
    'request to https://storage.googleapis.com/x failed, reason: socket hang up',
    'We encountered an internal error. Please try again.',
    'Service Unavailable',
    'ETIMEDOUT',
    'ECONNRESET',
    'Deadline exceeded',
    'rate limit exceeded',
    // Real prod shape: the log entry truncates the fetch wrapper's reason.
    'Read failed for time-series/v1/BKNG/BKNG271217C00173600.jsonl: request to https://storage.googleapis.com/x failed, reason: ',
    // Real prod shape: the io wrapper's reason is missing entirely.
    'Read failed for time-series/v1/QQQ/QQQ261030P00730000.jsonl: ',
    // Real prod shape: Google LB/5xx failures log the raw HTML error page.
    'Read failed for time-series/v1/QQQ/QQQ250707C00519000.jsonl: <!DOCTYPE html><html lang=en><meta charset=utf-8>',
    // Real prod shape: transport wrapper truncated mid-URL before the
    // 'failed, reason:' tail (AVGO 2026-11-27 entries) — the 'request to'
    // prefix alone identifies a network-level failure.
    'Read failed for time-series/v1/AVGO/AVGO261127P00260000.jsonl: request to https://storage.googleapis.com/storage/v1/b/av-options-time-series-bucket/o/time-serie',
  ])('classifies transient: %s', (message) => {
    expect(isTransientGcsError(new Error(message))).toBe(true);
  });

  it.each([429, 500, 502, 503, 504])('classifies transient http code: %s', (code) => {
    expect(isTransientGcsError(Object.assign(new Error('gcs'), { code }))).toBe(true);
  });

  it.each(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'])(
    'classifies transient string error code: %s',
    (code) => {
      expect(isTransientGcsError(Object.assign(new Error('gcs'), { code }))).toBe(true);
    },
  );

  it.each([
    'permission denied',
    'not found',
    'invalid argument',
    'Precondition Failed',
    // Guard: a bare 'retryable' pattern would substring-match this and
    // wrongly retry a permanent refusal.
    'request failed — not retryable',
    // Real prod permanent entry — must NOT be retried.
    'Read failed for time-series/v1/QQQ/QQQ250106C00534000.jsonl: Invalid Credentials',
  ])('classifies permanent: %s', (message) => {
    expect(isTransientGcsError(new Error(message))).toBe(false);
  });

  it('classifies permanent http code: 403', () => {
    expect(isTransientGcsError(Object.assign(new Error('forbidden'), { code: 403 }))).toBe(false);
  });
});

describe('withRetries', () => {
  it('returns on first success without retrying', async () => {
    const fn = jest.fn().mockResolvedValue('ok');
    await expect(withRetries(fn, { maxAttempts: 3, baseDelayMs: 0 })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a transient error then succeeds', async () => {
    const fn = jest.fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue('ok');
    await expect(withRetries(fn, { maxAttempts: 3, baseDelayMs: 0 })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('gives up after maxAttempts on persistent transient failure', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('Service Unavailable'));
    await expect(withRetries(fn, { maxAttempts: 3, baseDelayMs: 0 })).rejects.toThrow('Service Unavailable');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('fails fast on non-transient errors — no retry', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('permission denied'));
    await expect(withRetries(fn, { maxAttempts: 3, baseDelayMs: 0 })).rejects.toThrow('permission denied');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('maxAttempts=1 preserves single-attempt behavior', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('socket hang up'));
    await expect(withRetries(fn, { maxAttempts: 1, baseDelayMs: 0 })).rejects.toThrow('socket hang up');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
