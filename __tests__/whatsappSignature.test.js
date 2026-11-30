const crypto = require('crypto');
const { isValidSignature, signBody } = require('../src/services/whatsapp/signature');

const SECRET = 'app-secret';
const BODY = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');

describe('isValidSignature', () => {
  test('accepts Meta\'s sha256 HMAC of the raw body', () => {
    const hex = crypto.createHmac('sha256', SECRET).update(BODY).digest('hex');
    expect(isValidSignature(BODY, `sha256=${hex}`, SECRET)).toBe(true);
    expect(isValidSignature(BODY, `sha256=${hex.toUpperCase()}`, SECRET)).toBe(true);
  });

  test('signBody produces the same header', () => {
    expect(isValidSignature(BODY, signBody(BODY, SECRET), SECRET)).toBe(true);
  });

  test.each([
    ['a different secret', signBody(BODY, 'other-secret')],
    ['a changed body', signBody(Buffer.from('{}'), SECRET)],
    ['no header', undefined],
    ['the wrong prefix', signBody(BODY, SECRET).replace('sha256=', 'sha1=')],
    ['a short digest', 'sha256=abcd'],
  ])('rejects %s', (name, header) => {
    expect(isValidSignature(BODY, header, SECRET)).toBe(false);
  });

  test('rejects a non-buffer body or a missing secret', () => {
    expect(isValidSignature(BODY.toString(), signBody(BODY, SECRET), SECRET)).toBe(false);
    expect(isValidSignature(BODY, signBody(BODY, SECRET), '')).toBe(false);
  });
});
