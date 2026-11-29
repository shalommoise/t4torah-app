const { createWhatsAppClient, WhatsAppError } = require('../src/services/whatsapp/client');

const TOKEN = 'EAAG-secret-token';
const OPTIONS = { accessToken: TOKEN, phoneNumberId: '111222333', graphVersion: 'v23.0' };

const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });

describe('createWhatsAppClient', () => {
  test('needs its settings', () => {
    expect(() => createWhatsAppClient({ accessToken: TOKEN })).toThrow(/needs accessToken, phoneNumberId and graphVersion/);
  });

  describe('downloadMedia', () => {
    test('looks up the URL, then downloads it with the bearer token', async () => {
      const request = jest
        .fn()
        .mockResolvedValueOnce({ data: { url: 'https://lookaside.fbsbx.com/media?x=1', mime_type: 'audio/ogg', file_size: 5 } })
        .mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]).buffer });
      const client = createWhatsAppClient({ ...OPTIONS, request });

      const media = await client.downloadMedia('MEDIA1');

      expect(media.buffer).toEqual(Buffer.from([1, 2, 3]));
      expect(media.mimeType).toBe('audio/ogg');
      expect(request.mock.calls[0][0]).toMatchObject({
        method: 'GET',
        url: 'https://graph.facebook.com/v23.0/MEDIA1',
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(request.mock.calls[1][0]).toMatchObject({
        method: 'GET',
        url: 'https://lookaside.fbsbx.com/media?x=1',
        responseType: 'arraybuffer',
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
    });

    test('refuses a file over the limit before downloading it', async () => {
      const request = jest.fn().mockResolvedValueOnce({ data: { url: 'https://x', file_size: 11 } });
      const client = createWhatsAppClient({ ...OPTIONS, request, maxMediaBytes: 10 });

      await expect(client.downloadMedia('M')).rejects.toThrow(/over the 10-byte limit/);
      expect(request).toHaveBeenCalledTimes(1);
    });

    test('fails clearly without a URL or with an empty file', async () => {
      const noUrl = createWhatsAppClient({ ...OPTIONS, request: jest.fn().mockResolvedValue({ data: {} }) });
      await expect(noUrl.downloadMedia('M')).rejects.toThrow(/returned no URL/);

      const empty = createWhatsAppClient({
        ...OPTIONS,
        request: jest.fn().mockResolvedValueOnce({ data: { url: 'https://x' } }).mockResolvedValueOnce({ data: new ArrayBuffer(0) }),
      });
      await expect(empty.downloadMedia('M')).rejects.toThrow(/downloaded empty/);
    });

    test('reports Graph errors without the token', async () => {
      const request = jest.fn().mockRejectedValue(httpError(401, { error: { message: `Bad token ${TOKEN}`, code: 190 } }));
      const client = createWhatsAppClient({ ...OPTIONS, request });

      const error = await client.downloadMedia('M').catch((e) => e);
      expect(error).toBeInstanceOf(WhatsAppError);
      expect(error.status).toBe(401);
      expect(error.message).toBe('WhatsApp media lookup returned 401: Bad token [redacted] (code 190)');
    });

    test('reports network errors without the token', async () => {
      const request = jest.fn().mockRejectedValue(new Error(`socket hang up ${TOKEN}`));
      const client = createWhatsAppClient({ ...OPTIONS, request });

      await expect(client.downloadMedia('M')).rejects.toThrow('WhatsApp media lookup failed: socket hang up [redacted]');
    });
  });

  describe('sendText', () => {
    test('posts a text message without link previews', async () => {
      const request = jest.fn().mockResolvedValue({ data: { messages: [{ id: 'wamid.out' }] } });
      const client = createWhatsAppClient({ ...OPTIONS, request });

      await expect(client.sendText('447700900123', 'Hello')).resolves.toBe('wamid.out');
      expect(request.mock.calls[0][0]).toMatchObject({
        method: 'POST',
        url: 'https://graph.facebook.com/v23.0/111222333/messages',
        data: {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: '447700900123',
          type: 'text',
          text: { body: 'Hello', preview_url: false },
        },
      });
    });

    test('caps the text at 4096 characters', async () => {
      const request = jest.fn().mockResolvedValue({ data: {} });
      const client = createWhatsAppClient({ ...OPTIONS, request });

      await expect(client.sendText('1', 'x'.repeat(5000))).resolves.toBeNull();
      expect(request.mock.calls[0][0].data.text.body).toHaveLength(4096);
    });
  });
});
