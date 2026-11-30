const express = require('express');
const request = require('supertest');
const { createWhatsAppWebhookRouter } = require('../src/routes/whatsappWebhookRouter');
const { signBody } = require('../src/services/whatsapp/signature');

const SECRET = 'app-secret-for-tests';
const VERIFY = 'verify-token-for-tests';
const ENV_NAMES = ['WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'];
const saved = {};

const BODY = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'w1', from: '1', type: 'text', text: { body: 'x' } }] } }] }],
});

const buildApp = (processBody) => {
  const app = express();
  app.use('/webhooks/whatsapp', createWhatsAppWebhookRouter({ processBody, logger: { error: jest.fn() } }));
  app.use(express.json());
  return app;
};

/** Waits for the setImmediate the route uses to hand off processing. */
const flush = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

beforeEach(() => {
  ENV_NAMES.forEach((name) => {
    saved[name] = process.env[name];
  });
  process.env.WHATSAPP_APP_SECRET = SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;
});

afterEach(() => {
  ENV_NAMES.forEach((name) => {
    if (saved[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = saved[name];
    }
  });
});

describe('GET /webhooks/whatsapp (verification)', () => {
  const verify = (query) => request(buildApp(jest.fn())).get('/webhooks/whatsapp').query(query);

  test('echoes the challenge for the right token', async () => {
    const res = await verify({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1158201444' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('1158201444');
    expect(res.headers['content-type']).toMatch(/text\/plain/);
  });

  test.each([
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' }],
    [{ 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1' }],
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY }],
  ])('refuses %j', async (query) => {
    expect((await verify(query)).status).toBe(403);
  });

  test('503 when not configured', async () => {
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    expect((await verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '1' })).status).toBe(503);
  });
});

describe('POST /webhooks/whatsapp (events)', () => {
  const post = (app, body, signature) =>
    request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .send(body);

  test('answers 200 and processes a correctly signed body in the background', async () => {
    const processBody = jest.fn().mockResolvedValue([]);
    const res = await post(buildApp(processBody), BODY, signBody(BODY, SECRET));

    expect(res.status).toBe(200);
    await flush();
    expect(processBody).toHaveBeenCalledWith(JSON.parse(BODY));
  });

  test('401 for a bad signature, without processing', async () => {
    const processBody = jest.fn();
    const res = await post(buildApp(processBody), BODY, signBody(BODY, 'wrong-secret'));

    expect(res.status).toBe(401);
    await flush();
    expect(processBody).not.toHaveBeenCalled();
  });

  test('400 for a signed body that is not JSON', async () => {
    const processBody = jest.fn();
    const res = await post(buildApp(processBody), 'not json', signBody('not json', SECRET));
    expect(res.status).toBe(400);
    expect(processBody).not.toHaveBeenCalled();
  });

  test('503 when the app secret is not set', async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const res = await post(buildApp(jest.fn()), BODY, signBody(BODY, SECRET));
    expect(res.status).toBe(503);
  });

  test('a processing failure is logged, not surfaced', async () => {
    const logger = { error: jest.fn() };
    const app = express();
    app.use('/webhooks/whatsapp', createWhatsAppWebhookRouter({ processBody: jest.fn().mockRejectedValue(new Error('boom')), logger }));

    const res = await post(app, BODY, signBody(BODY, SECRET));
    expect(res.status).toBe(200);
    await flush();
    expect(logger.error).toHaveBeenCalledWith('[whatsapp] processing a webhook failed: boom');
  });
});

describe('the real app', () => {
  test('mounts the webhook before express.json, so signatures check out', async () => {
    const app = require('../src/app');
    const res = await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signBody(BODY, 'wrong-secret'))
      .send(BODY);
    // 401 (not 400/500) proves the raw body reached the signature check.
    expect(res.status).toBe(401);
  });

  test('serves the verification handshake', async () => {
    const app = require('../src/app');
    const res = await request(app)
      .get('/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': 'abc' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('abc');
  });
});
