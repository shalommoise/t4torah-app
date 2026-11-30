const { extractMessages, toInboundMessage, isAudioDocument } = require('../src/services/whatsapp/payload');

const NOW = 1764400000000;

const webhook = (messages, { field = 'messages', extra = {} } = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field, value: { messaging_product: 'whatsapp', messages, ...extra } }] }],
});

describe('toInboundMessage', () => {
  test('text', () => {
    expect(
      toInboundMessage({ id: 'wamid.1', from: '447700900123', timestamp: '1764400100', type: 'text', text: { body: '877. Title' } }, NOW)
    ).toEqual({
      id: 'wamid.1',
      from: '447700900123',
      receivedAt: 1764400100000,
      forwarded: false,
      kind: 'text',
      text: '877. Title',
      mediaId: null,
      mimeType: null,
    });
  });

  test('forwarded voice note', () => {
    const message = toInboundMessage(
      {
        id: 'wamid.2',
        from: '447700900123',
        timestamp: '1764400100',
        type: 'audio',
        context: { forwarded: true },
        audio: { id: 'MEDIA1', mime_type: 'audio/ogg; codecs=opus', voice: true },
      },
      NOW
    );
    expect(message).toMatchObject({ kind: 'audio', mediaId: 'MEDIA1', mimeType: 'audio/ogg; codecs=opus', forwarded: true, text: '' });
  });

  test('audio document with a caption carries the title', () => {
    const message = toInboundMessage(
      {
        id: 'wamid.3',
        from: '447700900123',
        timestamp: '1764400100',
        type: 'document',
        document: { id: 'MEDIA2', mime_type: 'audio/mpeg', filename: 'shiur.mp3', caption: '878. Another' },
      },
      NOW
    );
    expect(message).toMatchObject({ kind: 'audio', mediaId: 'MEDIA2', text: '878. Another' });
  });

  test('a non-audio document, an image or a reaction is "other"', () => {
    const pdf = toInboundMessage(
      { id: 'w', from: '1', type: 'document', document: { id: 'M', mime_type: 'application/pdf', filename: 'a.pdf' } },
      NOW
    );
    const image = toInboundMessage({ id: 'w', from: '1', type: 'image', image: { id: 'M' } }, NOW);
    expect(pdf).toMatchObject({ kind: 'other', type: 'document' });
    expect(image).toMatchObject({ kind: 'other', type: 'image' });
  });

  test('falls back to now without a usable timestamp', () => {
    expect(toInboundMessage({ id: 'w', from: '1', type: 'text', text: { body: 'x' } }, NOW).receivedAt).toBe(NOW);
  });
});

describe('isAudioDocument', () => {
  test.each([
    [{ mime_type: 'audio/mp4' }, true],
    [{ mime_type: 'application/octet-stream', filename: 'voice.opus' }, true],
    [{ mime_type: 'application/pdf', filename: 'x.pdf' }, false],
    [undefined, false],
  ])('%j → %s', (document, expected) => {
    expect(isAudioDocument(document)).toBe(expected);
  });
});

describe('extractMessages', () => {
  test('returns messages oldest first', () => {
    const body = webhook([
      { id: 'b', from: '1', timestamp: '20', type: 'text', text: { body: 'second' } },
      { id: 'a', from: '1', timestamp: '10', type: 'text', text: { body: 'first' } },
    ]);
    expect(extractMessages(body, NOW).map((m) => m.id)).toEqual(['a', 'b']);
  });

  test('ignores statuses, echoes, other objects and malformed bodies', () => {
    expect(extractMessages(webhook(undefined, { extra: { statuses: [{ id: 's' }] } }), NOW)).toEqual([]);
    expect(
      extractMessages(webhook([{ id: 'e', from: '1', type: 'text', text: { body: 'x' } }], { field: 'smb_message_echoes' }), NOW)
    ).toEqual([]);
    expect(extractMessages({ object: 'page', entry: [] }, NOW)).toEqual([]);
    expect(extractMessages(null, NOW)).toEqual([]);
    expect(extractMessages({ object: 'whatsapp_business_account', entry: [{}] }, NOW)).toEqual([]);
  });

  test('skips messages without an id or sender', () => {
    expect(extractMessages(webhook([{ type: 'text', text: { body: 'x' } }]), NOW)).toEqual([]);
  });
});
