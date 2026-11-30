const { getWhatsAppConfig, normalisePhone, parseSenders } = require('../src/config/whatsapp');

const ENV = {
  WHATSAPP_ACCESS_TOKEN: 'token-secret-value',
  WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
  WHATSAPP_APP_SECRET: 'app-secret-value',
  WHATSAPP_VERIFY_TOKEN: 'verify-me',
  WHATSAPP_ALLOWED_SENDERS: '+44 7700 900123, 447700900456',
};

describe('normalisePhone / parseSenders', () => {
  test('keeps digits only', () => {
    expect(normalisePhone('+44 (0)7700-900123')).toBe('4407700900123');
    expect(normalisePhone(undefined)).toBe('');
  });

  test('parses a comma-separated list, dropping blanks', () => {
    expect([...parseSenders('+447700900123, ,447700900456,')]).toEqual(['447700900123', '447700900456']);
  });
});

describe('getWhatsAppConfig', () => {
  test('reads every value, with defaults', () => {
    const config = getWhatsAppConfig(ENV);
    expect(config).toEqual({
      accessToken: 'token-secret-value',
      phoneNumberId: '123456789012345',
      appSecret: 'app-secret-value',
      verifyToken: 'verify-me',
      allowedSenders: new Set(['447700900123', '447700900456']),
      graphVersion: 'v23.0',
      pairWindowMs: 15 * 60 * 1000,
      tefillaMode: 'dry-run',
    });
  });

  test('overrides the defaults', () => {
    const config = getWhatsAppConfig({
      ...ENV,
      WHATSAPP_GRAPH_VERSION: 'v24.0',
      WHATSAPP_PAIR_WINDOW_MINUTES: '30',
      WHATSAPP_TEFILLA_MODE: 'live',
    });
    expect(config.graphVersion).toBe('v24.0');
    expect(config.pairWindowMs).toBe(30 * 60 * 1000);
    expect(config.tefillaMode).toBe('live');
  });

  test('lists every missing variable in one error', () => {
    expect(() => getWhatsAppConfig({})).toThrow(
      /WHATSAPP_ACCESS_TOKEN is not set; WHATSAPP_PHONE_NUMBER_ID is not set; WHATSAPP_APP_SECRET is not set; WHATSAPP_VERIFY_TOKEN is not set; WHATSAPP_ALLOWED_SENDERS is not set/
    );
  });

  test.each([
    [{ WHATSAPP_PHONE_NUMBER_ID: '+447700900000' }, /numeric phone number ID/],
    [{ WHATSAPP_ALLOWED_SENDERS: ', ,' }, /has no phone numbers/],
    [{ WHATSAPP_GRAPH_VERSION: '23' }, /WHATSAPP_GRAPH_VERSION must look like v23\.0/],
    [{ WHATSAPP_PAIR_WINDOW_MINUTES: '0' }, /WHATSAPP_PAIR_WINDOW_MINUTES must be a whole number/],
    [{ WHATSAPP_PAIR_WINDOW_MINUTES: '121' }, /WHATSAPP_PAIR_WINDOW_MINUTES must be a whole number/],
    [{ WHATSAPP_PAIR_WINDOW_MINUTES: '1.5' }, /WHATSAPP_PAIR_WINDOW_MINUTES must be a whole number/],
  ])('rejects %j', (override, message) => {
    expect(() => getWhatsAppConfig({ ...ENV, ...override })).toThrow(message);
  });

  test('never puts secrets in its errors', () => {
    try {
      getWhatsAppConfig({ ...ENV, WHATSAPP_GRAPH_VERSION: 'bad' });
    } catch (error) {
      expect(error.message).not.toContain('token-secret-value');
      expect(error.message).not.toContain('app-secret-value');
    }
  });
});
