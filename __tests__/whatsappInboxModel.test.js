const { query } = require('../src/config/env');
const {
  insertInboxMessage,
  selectPendingInbox,
  claimInboxRows,
  releaseInboxClaim,
  finishInboxClaim,
  cancelPendingInbox,
  supersedeInboxRows,
} = require('../src/models/whatsappInboxModel');

jest.mock('../src/config/env', () => ({
  query: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
});

const MESSAGE = {
  id: 'wamid.1',
  from: '447700900123',
  kind: 'audio',
  mediaId: 'MEDIA1',
  mimeType: 'audio/ogg',
  text: '',
  receivedAt: 1764400100000,
};

describe('insertInboxMessage', () => {
  test('inserts with parameters', async () => {
    query.mockResolvedValue([{ affectedRows: 1 }]);

    await expect(insertInboxMessage(MESSAGE)).resolves.toBe(true);

    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO whatsapp_inbox \(wa_message_id, sender, kind, media_id, mime_type, body, received_at_ms\)/);
    expect(params).toEqual(['wamid.1', '447700900123', 'audio', 'MEDIA1', 'audio/ogg', null, 1764400100000]);
  });

  test('returns false for a duplicate message ID', async () => {
    query.mockRejectedValue(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
    await expect(insertInboxMessage(MESSAGE)).resolves.toBe(false);
  });

  test('rethrows other errors', async () => {
    query.mockRejectedValue(new Error('connection lost'));
    await expect(insertInboxMessage(MESSAGE)).rejects.toThrow('connection lost');
  });
});

describe('selectPendingInbox', () => {
  test('selects the sender\'s pending rows since a time, oldest first', async () => {
    query.mockResolvedValue([[{ whatsapp_inbox_id: 1 }]]);

    await expect(selectPendingInbox('447700900123', 1000)).resolves.toEqual([{ whatsapp_inbox_id: 1 }]);

    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/WHERE sender = \? AND status = 'pending' AND received_at_ms >= \?/);
    expect(sql).toMatch(/ORDER BY received_at_ms, whatsapp_inbox_id/);
    expect(params).toEqual(['447700900123', 1000]);
  });
});

describe('claims', () => {
  test('claimInboxRows claims only pending rows and returns the count', async () => {
    query.mockResolvedValue([{ affectedRows: 2 }]);

    await expect(claimInboxRows([1, 2], 'claim-1')).resolves.toBe(2);

    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/SET status = 'claimed', claim_id = \?\s+WHERE whatsapp_inbox_id IN \(\?\) AND status = 'pending'/);
    expect(params).toEqual(['claim-1', [1, 2]]);
  });

  test('claimInboxRows with no ids does nothing', async () => {
    await expect(claimInboxRows([], 'claim-1')).resolves.toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  test('releaseInboxClaim puts claimed rows back to pending', async () => {
    query.mockResolvedValue([{ affectedRows: 1 }]);
    await expect(releaseInboxClaim('claim-1')).resolves.toBe(1);
    expect(query.mock.calls[0][0]).toMatch(/SET status = 'pending', claim_id = NULL WHERE claim_id = \? AND status = 'claimed'/);
  });

  test('finishInboxClaim records done or failed', async () => {
    query.mockResolvedValue([{ affectedRows: 2 }]);
    await expect(finishInboxClaim('claim-1', 'done')).resolves.toBe(2);
    expect(query.mock.calls[0][1]).toEqual(['done', 'claim-1']);
  });

  test('cancelPendingInbox cancels the sender\'s pending rows', async () => {
    query.mockResolvedValue([{ affectedRows: 3 }]);
    await expect(cancelPendingInbox('447700900123')).resolves.toBe(3);
    expect(query.mock.calls[0][0]).toMatch(/SET status = 'cancelled' WHERE sender = \? AND status = 'pending'/);
  });
});

describe('supersedeInboxRows', () => {
  test('cancels only the given rows that are still pending', async () => {
    query.mockResolvedValue([{ affectedRows: 2 }]);
    await expect(supersedeInboxRows([4, 5])).resolves.toBe(2);
    expect(query.mock.calls[0][0]).toMatch(/SET status = 'cancelled' WHERE whatsapp_inbox_id IN \(\?\) AND status = 'pending'/);
    expect(query.mock.calls[0][1]).toEqual([[4, 5]]);
  });

  test('does nothing for no rows', async () => {
    await expect(supersedeInboxRows([])).resolves.toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
