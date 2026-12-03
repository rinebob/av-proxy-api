/**
 * Spec for publishSymbolAddedBatch — the single publish seam for the
 * `partner-symbol-added` topic (Task #298 carries the deferred assertion
 * from the #295 review: `status` must land in Pub/Sub message attributes
 * for BOTH `ready` and `failed` payloads so subscribers can filter by
 * attribute without parsing the body).
 *
 * The Pub/Sub transport (`publishMessageToTopic`) is mocked — this spec
 * pins the attribute contract, not the network call.
 */
import { publishMessageToTopic } from '../../../src/v2/partner/pubsub-message.publisher';
import { publishSymbolAddedBatch } from '../../../src/v2/partner/symbol-added.publisher';
import type { SymbolAddedPayloadV1 } from '../../../src/v2/partner/schemas/symbol-added.schema';

jest.mock('../../../src/v2/partner/pubsub-message.publisher', () => ({
  publishMessageToTopic: jest.fn(async () => 'mock-message-id'),
}));

const mockPublish = publishMessageToTopic as jest.Mock;

const readyPayload = (): SymbolAddedPayloadV1 => ({
  version: 'v1',
  symbols: ['NVDA'],
  addedAtUTC: '2026-12-03T00:00:00.000Z',
  status: 'ready',
  availableIntervals: ['daily', 'weekly', 'monthly'] as SymbolAddedPayloadV1['availableIntervals'],
  companyInfoAvailable: true,
});

const failedPayload = (): SymbolAddedPayloadV1 => ({
  version: 'v1',
  symbols: ['ZZZZ'],
  addedAtUTC: '2026-12-03T00:00:00.000Z',
  status: 'failed',
  failureReason: 'SYMBOL_NOT_FOUND',
  availableIntervals: [],
});

beforeEach(() => mockPublish.mockClear());

describe('publishSymbolAddedBatch — message attributes', () => {
  it.each(['ready', 'failed'] as const)('status:%s lands in attributes for attribute-based routing', async (status) => {
    const payload = status === 'ready' ? readyPayload() : failedPayload();
    await publishSymbolAddedBatch(payload, { symbol: payload.symbols[0] });

    expect(mockPublish).toHaveBeenCalledTimes(1);
    const call = mockPublish.mock.calls[0][0];
    expect(call.attributes).toMatchObject({ status, version: 'v1' });
  });

  it('caller attributes merge alongside status/version', async () => {
    await publishSymbolAddedBatch(readyPayload(), { symbol: 'NVDA', traceId: 't-1' });
    expect(mockPublish.mock.calls[0][0].attributes).toMatchObject({
      status: 'ready', version: 'v1', symbol: 'NVDA', traceId: 't-1',
    });
  });

  it('publishes the validated payload to the partner-symbol-added topic', async () => {
    await publishSymbolAddedBatch(readyPayload(), { symbol: 'NVDA' });
    const call = mockPublish.mock.calls[0][0];
    expect(call.topicName).toBe('partner-symbol-added');
    expect(call.payload).toMatchObject({ status: 'ready', symbols: ['NVDA'] });
  });

  it('invalid payload (failed without failureReason) → validation throws, nothing published', async () => {
    const bad = { ...failedPayload(), failureReason: undefined } as unknown as SymbolAddedPayloadV1;
    await expect(publishSymbolAddedBatch(bad)).rejects.toThrow();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('empty symbols array → no-op, nothing published', async () => {
    const r = await publishSymbolAddedBatch({ ...readyPayload(), symbols: [] });
    expect(r).toBeUndefined();
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
