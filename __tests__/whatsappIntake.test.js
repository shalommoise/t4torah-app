const { createIntake, findPair, describeResult, describeFailure, formatWhen } = require('../src/services/whatsapp/intake');

const SHALOM = '447700900123';
const STRANGER = '447700900999';
const NOW = Date.UTC(2026, 10, 29, 15, 0, 0);
const WINDOW = 15 * 60 * 1000;
const TITLE = '877. Which ‘Good Years’ Do We Refer To?';
const TZ = 'Europe/London';

/** An in-memory whatsapp_inbox with the model's semantics. */
const createFakeInbox = () => {
  const rows = [];
  let nextId = 1;
  return {
    rows,
    insert: jest.fn(async (m) => {
      if (rows.some((r) => r.wa_message_id === m.id)) {
        return false;
      }
      rows.push({
        whatsapp_inbox_id: nextId++,
        wa_message_id: m.id,
        sender: m.from,
        kind: m.kind,
        media_id: m.mediaId || null,
        body: m.text || null,
        received_at_ms: m.receivedAt,
        status: 'pending',
        claim_id: null,
      });
      return true;
    }),
    selectPending: jest.fn(async (sender, since) =>
      rows.filter((r) => r.sender === sender && r.status === 'pending' && r.received_at_ms >= since)
    ),
    claim: jest.fn(async (ids, claimId) => {
      let count = 0;
      rows.forEach((r) => {
        if (ids.includes(r.whatsapp_inbox_id) && r.status === 'pending') {
          Object.assign(r, { status: 'claimed', claim_id: claimId });
          count += 1;
        }
      });
      return count;
    }),
    release: jest.fn(async (claimId) => {
      rows.filter((r) => r.claim_id === claimId && r.status === 'claimed').forEach((r) => Object.assign(r, { status: 'pending', claim_id: null }));
    }),
    finish: jest.fn(async (claimId, status) => {
      rows.filter((r) => r.claim_id === claimId && r.status === 'claimed').forEach((r) => Object.assign(r, { status }));
    }),
    cancel: jest.fn(async (sender) => {
      const pending = rows.filter((r) => r.sender === sender && r.status === 'pending');
      pending.forEach((r) => Object.assign(r, { status: 'cancelled' }));
      return pending.length;
    }),
    supersede: jest.fn(async (ids) => {
      const pending = rows.filter((r) => ids.includes(r.whatsapp_inbox_id) && r.status === 'pending');
      pending.forEach((r) => Object.assign(r, { status: 'cancelled' }));
      return pending.length;
    }),
  };
};

const tefillaConfig = (mode = 'test') => ({ mode, timeZone: TZ });

const setup = (overrides = {}) => {
  const inbox = createFakeInbox();
  const client = {
    downloadMedia: jest.fn().mockResolvedValue({ buffer: Buffer.from('OggS-audio'), mimeType: 'audio/ogg' }),
    sendText: jest.fn().mockResolvedValue('wamid.out'),
  };
  const runPipeline = jest.fn().mockResolvedValue({
    status: 'scheduled',
    mode: 'test',
    title: TITLE,
    plan: { email: { action: 'schedule', at: new Date(Date.UTC(2026, 10, 30, 5, 15)) } },
    castos: { episodeId: 9, reused: false },
  });
  const logger = { log: jest.fn(), error: jest.fn() };
  let clock = NOW;
  const intake = createIntake({
    config: { allowedSenders: new Set([SHALOM]), pairWindowMs: WINDOW },
    client,
    getTefillaConfig: () => tefillaConfig(),
    runPipeline,
    inbox,
    now: () => clock,
    newClaimId: () => 'claim-1',
    logger,
    ...overrides,
  });
  return { intake, inbox, client, runPipeline, logger, tick: (ms) => (clock += ms) };
};

const audio = (id, extra = {}) => ({ id, from: SHALOM, kind: 'audio', mediaId: `MEDIA-${id}`, mimeType: 'audio/ogg', text: '', receivedAt: NOW, ...extra });
const text = (id, body, extra = {}) => ({ id, from: SHALOM, kind: 'text', text: body, mediaId: null, receivedAt: NOW, ...extra });
const replies = (client) => client.sendText.mock.calls.map(([, body]) => body);

describe('pairing', () => {
  test('audio then title runs the pipeline once with both', async () => {
    const { intake, inbox, client, runPipeline } = setup();

    await expect(intake.handleMessage(audio('a1'))).resolves.toEqual({ action: 'waiting', kind: 'audio' });
    expect(runPipeline).not.toHaveBeenCalled();

    const outcome = await intake.handleMessage(text('t1', TITLE));

    expect(outcome).toEqual({ action: 'published', status: 'scheduled', title: TITLE });
    expect(client.downloadMedia).toHaveBeenCalledWith('MEDIA-a1');
    expect(runPipeline).toHaveBeenCalledWith({ audio: Buffer.from('OggS-audio'), title: TITLE, config: tefillaConfig() });
    expect(inbox.rows.map((r) => r.status)).toEqual(['done', 'done']);
    expect(replies(client)).toEqual([
      '🎧 Got the audio. Now send its title.',
      `⏳ Got "${TITLE}". Publishing (test)…`,
      `✅ "${TITLE}" scheduled to the TEST show and audience for 05:15 Mon 30 Nov.\nCastos episode created; email campaign scheduled.`,
    ]);
  });

  test('title then audio works too', async () => {
    const { intake, client, runPipeline } = setup();

    await expect(intake.handleMessage(text('t1', TITLE))).resolves.toEqual({ action: 'waiting', kind: 'text' });
    expect(replies(client)[0]).toBe(`📝 Got the title "${TITLE}". Now forward the audio.`);

    await intake.handleMessage(audio('a1'));
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  test('an audio document with a caption is a shiur on its own', async () => {
    const { intake, runPipeline } = setup();

    await intake.handleMessage(audio('a1', { text: '878. Captioned' }));

    expect(runPipeline).toHaveBeenCalledWith(expect.objectContaining({ title: '878. Captioned' }));
  });

  test('messages outside the window do not pair', async () => {
    const { intake, runPipeline, tick } = setup();

    await intake.handleMessage(audio('a1'));
    tick(WINDOW + 1000);
    await expect(intake.handleMessage(text('t1', TITLE, { receivedAt: NOW + WINDOW + 1000 }))).resolves.toMatchObject({
      action: 'waiting',
    });
    expect(runPipeline).not.toHaveBeenCalled();
  });

  test('a redelivered message is handled once', async () => {
    const { intake, runPipeline } = setup();

    await intake.handleMessage(audio('a1'));
    await intake.handleMessage(text('t1', TITLE));
    await expect(intake.handleMessage(text('t1', TITLE))).resolves.toEqual({ action: 'duplicate' });
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  test('an older pending title is dropped, so it cannot pair with the next audio', async () => {
    const { intake, inbox, client, runPipeline } = setup();
    const corrected = '877. Which Good Years Do We Refer To?';

    await intake.handleMessage(text('t1', TITLE));
    await intake.handleMessage(text('t2', corrected));
    await intake.handleMessage(audio('a1'));

    expect(runPipeline).toHaveBeenCalledTimes(1);
    expect(runPipeline).toHaveBeenCalledWith(expect.objectContaining({ title: corrected }));
    expect(inbox.supersede).toHaveBeenCalledWith([1]);
    expect(inbox.rows.map((r) => r.status)).toEqual(['cancelled', 'done', 'done']);
    expect(replies(client)).toContain(`⏳ Got "${corrected}". Publishing (test)… (1 older pending message dropped)`);

    // The next shiur's audio waits for its own title.
    await expect(intake.handleMessage(audio('a2'))).resolves.toEqual({ action: 'waiting', kind: 'audio' });
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  test('a captioned audio drops the pending audio and title it replaces', async () => {
    const { intake, inbox, client } = setup();

    await intake.handleMessage(audio('a1'));
    await intake.handleMessage(audio('a2', { text: '878. Captioned' }));

    expect(inbox.rows.map((r) => r.status)).toEqual(['cancelled', 'done']);
    expect(replies(client)).toContain('⏳ Got "878. Captioned". Publishing (test)… (1 older pending message dropped)');
  });

  test('a failure to drop older rows is logged and the shiur still runs', async () => {
    const { intake, inbox, runPipeline, logger } = setup();
    inbox.supersede.mockRejectedValueOnce(new Error('db hiccup'));

    await intake.handleMessage(text('t1', 'old title'));
    await intake.handleMessage(text('t2', TITLE));
    await expect(intake.handleMessage(audio('a1'))).resolves.toEqual(expect.objectContaining({ action: 'published' }));

    expect(runPipeline).toHaveBeenCalledWith(expect.objectContaining({ title: TITLE }));
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/cancelling superseded rows 1 failed: db hiccup/));
  });

  test('a pair with nothing else pending drops nothing', async () => {
    const { intake, inbox } = setup();
    await intake.handleMessage(audio('a1'));
    await intake.handleMessage(text('t1', TITLE));
    expect(inbox.supersede).not.toHaveBeenCalled();
  });

  test('a pair another delivery already claimed is skipped', async () => {
    const { intake, inbox, runPipeline } = setup();
    await intake.handleMessage(audio('a1'));
    inbox.claim.mockResolvedValueOnce(1);

    await expect(intake.handleMessage(text('t1', TITLE))).resolves.toEqual({ action: 'raced' });
    expect(inbox.release).toHaveBeenCalledWith('claim-1');
    expect(runPipeline).not.toHaveBeenCalled();
  });
});

describe('senders and commands', () => {
  test('ignores senders not on the allowlist, without replying', async () => {
    const { intake, inbox, client } = setup();

    await expect(intake.handleMessage(audio('a1', { from: STRANGER }))).resolves.toEqual({ action: 'ignored' });
    expect(inbox.insert).not.toHaveBeenCalled();
    expect(client.sendText).not.toHaveBeenCalled();
  });

  test('CANCEL forgets pending messages', async () => {
    const { intake, inbox, client, runPipeline } = setup();
    await intake.handleMessage(audio('a1'));

    await expect(intake.handleMessage(text('c1', ' cancel '))).resolves.toEqual({ action: 'cancelled', count: 1 });
    expect(inbox.rows[0].status).toBe('cancelled');
    expect(replies(client)[1]).toBe('🗑️ Cancelled 1 pending message.');

    await intake.handleMessage(text('t1', TITLE));
    expect(runPipeline).not.toHaveBeenCalled();
  });

  test('CANCEL with nothing pending says so', async () => {
    const { intake, client } = setup();
    await intake.handleMessage(text('c1', 'CANCEL'));
    expect(replies(client)).toEqual(['Nothing pending to cancel.']);
  });

  test('HELP explains the flow and is not stored', async () => {
    const { intake, inbox, client } = setup();
    await expect(intake.handleMessage(text('h1', 'help'))).resolves.toEqual({ action: 'help' });
    expect(inbox.insert).not.toHaveBeenCalled();
    expect(replies(client)[0]).toMatch(/forward the shiur audio and its title/);
  });

  test('unsupported messages get a hint; empty texts are ignored', async () => {
    const { intake, inbox, client } = setup();
    await expect(intake.handleMessage({ id: 'i1', from: SHALOM, kind: 'other', type: 'image', text: '' })).resolves.toEqual({
      action: 'unsupported',
    });
    expect(replies(client)[0]).toMatch(/^That image message isn't used\./);
    await expect(intake.handleMessage(text('e1', '   '))).resolves.toEqual({ action: 'empty' });
    expect(inbox.insert).not.toHaveBeenCalled();
  });

  test.each(['reaction', 'system', 'request_welcome'])('a %s message is ignored without a reply', async (type) => {
    const { intake, inbox, client } = setup();
    await expect(intake.handleMessage({ id: 'r1', from: SHALOM, kind: 'other', type, text: '' })).resolves.toEqual({
      action: 'ignored',
    });
    expect(client.sendText).not.toHaveBeenCalled();
    expect(inbox.insert).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  test('a pipeline error is reported and the pair marked failed', async () => {
    const { intake, inbox, client, runPipeline } = setup();
    runPipeline.mockRejectedValue(Object.assign(new Error('Castos returned 500'), { stage: 'castos', status: 502 }));

    await intake.handleMessage(audio('a1'));
    await expect(intake.handleMessage(text('t1', TITLE))).resolves.toEqual({ action: 'failed', title: TITLE, error: 'Castos returned 500' });

    expect(inbox.rows.map((r) => r.status)).toEqual(['failed', 'failed']);
    expect(replies(client)[2]).toBe(`❌ "${TITLE}" failed at castos: Castos returned 500`);
  });

  test('a download error is reported too', async () => {
    const { intake, client, runPipeline } = setup();
    client.downloadMedia.mockRejectedValue(new Error('WhatsApp media lookup returned 404: gone'));

    await intake.handleMessage(audio('a1'));
    await intake.handleMessage(text('t1', TITLE));

    expect(runPipeline).not.toHaveBeenCalled();
    expect(replies(client)[2]).toBe(`❌ "${TITLE}" failed: WhatsApp media lookup returned 404: gone`);
  });

  test('a config error (e.g. mode not allowed) is reported, not thrown', async () => {
    const { intake, client } = setup({
      getTefillaConfig: () => {
        throw new Error('mode "live" is not allowed on this server');
      },
    });
    await intake.handleMessage(audio('a1'));
    await intake.handleMessage(text('t1', TITLE));
    expect(replies(client)[1]).toMatch(/failed: mode "live" is not allowed/);
  });

  test('a failed reply is logged, not thrown', async () => {
    const { intake, client, logger } = setup();
    client.sendText.mockRejectedValue(new Error('WhatsApp send returned 400'));

    await expect(intake.handleMessage(audio('a1'))).resolves.toEqual({ action: 'waiting', kind: 'audio' });
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/reply to 447700900123 failed/));
  });
});

describe('processWebhookBody', () => {
  const body = (messages) => ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { messages } }] }],
  });

  test('handles each message in order and never throws', async () => {
    const { intake, inbox, runPipeline } = setup();
    inbox.selectPending.mockRejectedValueOnce(new Error('db down'));

    const outcomes = await intake.processWebhookBody(
      body([
        { id: 'a1', from: SHALOM, timestamp: String(NOW / 1000), type: 'audio', audio: { id: 'M1' } },
        { id: 't1', from: SHALOM, timestamp: String(NOW / 1000 + 1), type: 'text', text: { body: TITLE } },
      ])
    );

    expect(outcomes[0]).toEqual({ action: 'error', error: 'db down' });
    expect(outcomes[1]).toMatchObject({ action: 'published' });
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });
});

describe('helpers', () => {
  test('findPair prefers the newest audio and the newest title', () => {
    const rows = [
      { whatsapp_inbox_id: 1, kind: 'text', body: 'old title' },
      { whatsapp_inbox_id: 2, kind: 'audio', body: null },
      { whatsapp_inbox_id: 3, kind: 'text', body: 'new title' },
    ];
    expect(findPair(rows)).toEqual({ audio: rows[1], titleRow: rows[2], title: 'new title' });
    expect(findPair([rows[0]])).toBeNull();
    expect(findPair([rows[1]])).toBeNull();
  });

  test('describeResult covers dry-run, sent and a log warning', () => {
    expect(describeResult({ status: 'dry-run', title: TITLE }, TZ)).toMatch(/^🧪 Dry run for/);
    expect(
      describeResult({ status: 'sent', mode: 'live', title: TITLE, castos: { reused: true }, logError: 'send_log write failed' }, TZ)
    ).toBe(`✅ "${TITLE}" published and emailed now.\nexisting Castos episode reused.\n⚠️ send_log write failed`);
  });

  test('describeFailure truncates long messages', () => {
    const message = describeFailure(TITLE, new Error('x'.repeat(600)));
    expect(message.length).toBeLessThan(600);
    expect(message.endsWith('…')).toBe(true);
  });

  test('formatWhen formats in the time zone', () => {
    expect(formatWhen(new Date(Date.UTC(2026, 6, 1, 4, 15)), TZ)).toBe('05:15 Wed 1 Jul');
    expect(formatWhen('not a date', TZ)).toBe('not a date');
  });
});
