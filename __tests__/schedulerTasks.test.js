const { createScheduledTasks, buildScheduledTasks } = require('../src/services/scheduler/tasks');

// 22:00 on Tue 10 Nov 2026 in London (GMT).
const NOW = new Date('2026-11-10T22:00:00Z');
const EMAIL_CONFIG = { bucketUrl: 'https://bucket.test', assetsUrl: null, unsubscribeUrl: '*|UNSUB|*' };
const CASTOS = { apiKey: 'key', testPodcastId: '1', livePodcastId: '2', publishTime: '05:15', timeZone: 'Europe/London' };

const okReport = (date) => ({ date, mode: 'live', status: 'sent', ok: true, results: [] });

const makeDeps = (overrides = {}) => ({
  live: true,
  sendConfig: { channels: ['email'], programs: ['time4mishna'], outboxDir: 'outbox' },
  mailchimp: { audienceId: 'a' },
  emailConfig: EMAIL_CONFIG,
  schedulerConfig: { castos: true, castosDays: 3, eveningTime: '21:00', timeZone: 'Europe/London' },
  castos: CASTOS,
  podcastId: '2',
  runDailySend: jest.fn(async ({ date }) => okReport(date)),
  findSendLog: jest.fn(async () => [{ status: 'sent', attempts: 1 }]),
  formatSendReport: jest.fn((report) => [`email ${report.date} ${report.status}`]),
  getDailyContent: jest.fn(async (date) => ({ date: { gregorian_date: date } })),
  publishDailyEpisode: jest.fn(async () => ({ status: 'exists', title: 't', episodeId: 9 })),
  createCastosClient: jest.fn(() => ({})),
  formatCastosResult: jest.fn((result, { date }) => `castos ${date} ${result.status}`),
  logger: { log: jest.fn(), error: jest.fn() },
  now: () => NOW,
  ...overrides,
});

describe('createScheduledTasks', () => {
  test('evening: email for tomorrow, then Castos for tomorrow and the next days', async () => {
    const deps = makeDeps();
    const result = await createScheduledTasks(deps).evening();

    expect(result).toEqual({ ok: true, failures: [] });
    expect(deps.runDailySend).toHaveBeenCalledTimes(1);
    expect(deps.runDailySend).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-11-11',
        dryRun: false,
        channels: ['email'],
        programs: ['time4mishna'],
        emailConfig: EMAIL_CONFIG,
        mailchimp: { audienceId: 'a' },
      })
    );
    expect(deps.getDailyContent.mock.calls.map(([date]) => date)).toEqual(['2026-11-11', '2026-11-12', '2026-11-13']);
    expect(deps.publishDailyEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ podcastId: '2', dryRun: false, now: NOW, publishTime: '05:15', bucketUrl: 'https://bucket.test' })
    );
  });

  test('morning: email and Castos for today', async () => {
    const deps = makeDeps();
    await createScheduledTasks(deps).morning();

    expect(deps.runDailySend.mock.calls[0][0].date).toBe('2026-11-10');
    expect(deps.getDailyContent.mock.calls.map(([date]) => date)).toEqual(['2026-11-10']);
  });

  test('dry-run mode runs both as dry runs', async () => {
    const deps = makeDeps({ live: false });
    await createScheduledTasks(deps).morning();

    expect(deps.runDailySend.mock.calls[0][0].dryRun).toBe(true);
    expect(deps.publishDailyEpisode.mock.calls[0][0].dryRun).toBe(true);
  });

  test('a failed step is logged and the rest still run', async () => {
    const deps = makeDeps({
      runDailySend: jest.fn(async ({ date }) => ({ date, status: 'failed', ok: false, results: [] })),
      publishDailyEpisode: jest
        .fn()
        .mockRejectedValueOnce(new Error('Castos down'))
        .mockResolvedValue({ status: 'created' }),
    });
    const result = await createScheduledTasks(deps).evening();

    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['email 2026-11-11: status failed', 'castos 2026-11-11: Castos down']);
    expect(deps.publishDailyEpisode).toHaveBeenCalledTimes(3);
    expect(deps.logger.error).toHaveBeenCalledWith('email 2026-11-11 failed');
    expect(deps.logger.error).toHaveBeenCalledWith('[scheduler] [live] castos 2026-11-11: Castos down');
  });

  test('a date missing from dates_table fails that Castos step', async () => {
    const deps = makeDeps({ getDailyContent: jest.fn(async () => null) });
    const result = await createScheduledTasks(deps).morning();
    expect(result.failures).toEqual(['castos 2026-11-10: 2026-11-10 is not in dates_table']);
  });

  test('skips Castos when it is off', async () => {
    const deps = makeDeps({ schedulerConfig: { castos: false, castosDays: 7 } });
    await createScheduledTasks(deps).evening();
    expect(deps.publishDailyEpisode).not.toHaveBeenCalled();
  });
});

describe('catchUp', () => {
  // 06:05 on Mon 30 Nov 2026: when the 21:00 Sunday timer fired after the laptop slept.
  const MONDAY_MORNING = new Date('2026-11-30T06:05:00Z');
  const noRow = () => jest.fn(async () => []);

  test('sends the email that never went out (the missed Monday)', async () => {
    const deps = makeDeps({ now: () => MONDAY_MORNING, findSendLog: noRow() });
    const result = await createScheduledTasks(deps).catchUp();

    expect(result).toEqual({ ok: true, failures: [], date: '2026-11-30' });
    expect(deps.findSendLog).toHaveBeenCalledWith({
      date: '2026-11-30',
      program: 'time4mishna',
      channel: 'email',
      mode: 'live',
      audience: 'a',
    });
    expect(deps.runDailySend).toHaveBeenCalledTimes(1);
    expect(deps.runDailySend).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-11-30', dryRun: false, mailchimp: { audienceId: 'a' } })
    );
    expect(deps.publishDailyEpisode).not.toHaveBeenCalled();
    expect(deps.logger.log).toHaveBeenCalledWith('[scheduler] [live] catch-up: email 2026-11-30 has not gone out; sending it now');
  });

  test('after the evening run time it is tomorrow\'s email that is due', async () => {
    const deps = makeDeps({ now: () => new Date('2026-11-29T21:06:00Z'), findSendLog: noRow() });
    await createScheduledTasks(deps).catchUp();
    expect(deps.runDailySend.mock.calls[0][0].date).toBe('2026-11-30');
  });

  test('does nothing when send_log says it was sent', async () => {
    const deps = makeDeps({ now: () => MONDAY_MORNING });
    const result = await createScheduledTasks(deps).catchUp();

    expect(result).toEqual({ ok: true, failures: [], date: null });
    expect(deps.runDailySend).not.toHaveBeenCalled();
    expect(deps.logger.log).not.toHaveBeenCalled();
  });

  test('leaves a claimed row alone: it is in progress or may have gone out', async () => {
    const deps = makeDeps({ now: () => MONDAY_MORNING, findSendLog: jest.fn(async () => [{ status: 'claimed', attempts: 1 }]) });
    await expect(createScheduledTasks(deps).catchUp()).resolves.toMatchObject({ date: null });
    expect(deps.runDailySend).not.toHaveBeenCalled();
  });

  test('retries a failed send until send_log counts 3 attempts', async () => {
    const failedRow = (attempts) => jest.fn(async () => [{ status: 'failed', attempts }]);

    const retry = makeDeps({ now: () => MONDAY_MORNING, findSendLog: failedRow(2) });
    await createScheduledTasks(retry).catchUp();
    expect(retry.runDailySend).toHaveBeenCalledTimes(1);

    const giveUp = makeDeps({ now: () => MONDAY_MORNING, findSendLog: failedRow(3) });
    await createScheduledTasks(giveUp).catchUp();
    expect(giveUp.runDailySend).not.toHaveBeenCalled();
  });

  test('sends when any one program or channel has no row', async () => {
    const deps = makeDeps({
      now: () => MONDAY_MORNING,
      sendConfig: { channels: ['email'], programs: ['time4mishna', 'time4nach'], outboxDir: 'outbox' },
      findSendLog: jest.fn(async ({ program }) => (program === 'time4mishna' ? [{ status: 'sent', attempts: 1 }] : [])),
    });
    await createScheduledTasks(deps).catchUp();

    expect(deps.findSendLog.mock.calls.map(([key]) => key.program)).toEqual(['time4mishna', 'time4nach']);
    expect(deps.runDailySend).toHaveBeenCalledTimes(1);
  });

  test('a dry run without Mailchimp config checks the dry-run rows with no audience', async () => {
    const deps = makeDeps({ live: false, mailchimp: undefined, now: () => MONDAY_MORNING, findSendLog: noRow() });
    await createScheduledTasks(deps).catchUp();
    expect(deps.findSendLog).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dry-run', audience: '' }));
    expect(deps.runDailySend.mock.calls[0][0].dryRun).toBe(true);
  });

  test('a failed send is reported and tried again next time', async () => {
    const deps = makeDeps({
      now: () => MONDAY_MORNING,
      findSendLog: noRow(),
      runDailySend: jest.fn(async ({ date }) => ({ date, status: 'failed', ok: false, results: [] })),
    });
    const tasks = createScheduledTasks(deps);

    await expect(tasks.catchUp()).resolves.toEqual({
      ok: false,
      failures: ['catch-up email 2026-11-30: status failed'],
      date: '2026-11-30',
    });
    await tasks.catchUp();
    expect(deps.runDailySend).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['skipped', true, 'No send on Shabbos or Yom Tov'],
    ['no-date', false, '2026-11-30 is not in dates_table'],
  ])('stops checking a date whose send is %s', async (status, ok, reason) => {
    const deps = makeDeps({
      now: () => MONDAY_MORNING,
      findSendLog: noRow(),
      runDailySend: jest.fn(async ({ date }) => ({ date, status, ok, reason, results: [] })),
    });
    const tasks = createScheduledTasks(deps);

    await tasks.catchUp();
    await expect(tasks.catchUp()).resolves.toEqual({ ok: true, failures: [], date: null });
    expect(deps.findSendLog).toHaveBeenCalledTimes(1);
    expect(deps.runDailySend).toHaveBeenCalledTimes(1);
  });
});

describe('buildScheduledTasks', () => {
  const LIVE_ENV = {
    SEND_MODE: 'live',
    SEND_CHANNELS: 'email',
    SEND_PROGRAMS: 'time4mishna',
    BUCKET_PATH: 'https://bucket.test',
    CASTOS_API_KEY: 'key',
    CASTOS_PODCAST_ID: '1',
  };
  const schedulerConfig = { castos: true, castosDays: 7, castosPodcast: 'live' };
  const logger = { log: jest.fn(), error: jest.fn() };

  test('needs BUCKET_PATH', () => {
    expect(() => buildScheduledTasks({ ...LIVE_ENV, BUCKET_PATH: '' }, schedulerConfig, logger)).toThrow('BUCKET_PATH');
  });

  test('live sends can go to the Castos test show and a test audience', async () => {
    const tasks = buildScheduledTasks(
      {
        ...LIVE_ENV,
        MAILCHIMP_API_KEY: 'abc-us1',
        MAILCHIMP_AUDIENCE_ID: 'test-audience',
        MAILCHIMP_FROM_NAME: 'Time4Mishna',
        MAILCHIMP_REPLY_TO: 'a@b.test',
      },
      { ...schedulerConfig, castosPodcast: 'test' },
      logger
    );
    expect(tasks).toEqual({
      evening: expect.any(Function),
      morning: expect.any(Function),
      catchUp: expect.any(Function),
    });
  });

  test('the live Castos show needs CASTOS_LIVE_PODCAST_ID', () => {
    expect(() =>
      buildScheduledTasks({ ...LIVE_ENV, SEND_CHANNELS: 'whatsapp' }, schedulerConfig, logger)
    ).toThrow('CASTOS_LIVE_PODCAST_ID');
  });

  test('live email needs the Mailchimp config', () => {
    expect(() =>
      buildScheduledTasks({ ...LIVE_ENV, CASTOS_LIVE_PODCAST_ID: '2' }, schedulerConfig, logger)
    ).toThrow(/MAILCHIMP/);
  });
});
