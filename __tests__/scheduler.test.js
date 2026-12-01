const { startScheduler } = require('../src/services/scheduler');

const fakeCron = () => {
  const jobs = [];
  return {
    jobs,
    schedule: jest.fn((expression, fn, options) => {
      const job = { expression, fn, options, stop: jest.fn() };
      jobs.push(job);
      return job;
    }),
  };
};

const logger = () => ({ log: jest.fn(), error: jest.fn() });
const runWithRole = jest.fn((role, fn) => fn());
const ENABLED = { SCHEDULER_ENABLED: 'true' };

beforeEach(() => runWithRole.mockClear());

describe('startScheduler', () => {
  test('does nothing unless SCHEDULER_ENABLED=true', () => {
    const cron = fakeCron();
    const buildTasks = jest.fn();
    const log = logger();

    expect(startScheduler({ env: {}, cron, buildTasks, logger: log, runWithRole })).toBeNull();
    expect(cron.schedule).not.toHaveBeenCalled();
    expect(buildTasks).not.toHaveBeenCalled();
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining('[scheduler] off'));
  });

  test('a config problem logs NOT STARTED instead of throwing', () => {
    const cron = fakeCron();
    const log = logger();
    const buildTasks = jest.fn(() => {
      throw new Error('BUCKET_PATH is required');
    });

    expect(startScheduler({ env: ENABLED, cron, buildTasks, logger: log, runWithRole })).toBeNull();
    expect(cron.schedule).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith('[scheduler] NOT STARTED: BUCKET_PATH is required');
  });

  test('a node-cron that fails to load logs NOT STARTED instead of throwing', () => {
    const log = logger();
    jest.isolateModules(() => {
      jest.doMock('node-cron', () => {
        throw new Error("Cannot find module 'node-cron'");
      });
      const { startScheduler: start } = require('../src/services/scheduler');

      expect(start({ env: ENABLED, buildTasks: jest.fn(), logger: log, runWithRole })).toBeNull();
    });
    jest.dontMock('node-cron');
    expect(log.error).toHaveBeenCalledWith("[scheduler] NOT STARTED: Cannot find module 'node-cron'");
  });

  test('does not load node-cron when the scheduler is off', () => {
    jest.isolateModules(() => {
      jest.doMock('node-cron', () => {
        throw new Error('should not be loaded');
      });
      const { startScheduler: start } = require('../src/services/scheduler');

      expect(start({ env: {}, logger: logger() })).toBeNull();
    });
    jest.dontMock('node-cron');
  });

  test('schedules the evening and morning runs and the catch-up in Europe/London', () => {
    const cron = fakeCron();
    const tasks = { evening: jest.fn(), morning: jest.fn(), catchUp: jest.fn() };

    startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: logger(), runWithRole });

    expect(cron.jobs.map(({ expression, options }) => [expression, options.timezone])).toEqual([
      ['0 21 * * *', 'Europe/London'],
      ['30 4 * * *', 'Europe/London'],
      ['*/10 * * * *', 'Europe/London'],
    ]);
  });

  test('SCHEDULER_CATCHUP_MINUTES=0 turns the catch-up off', () => {
    const cron = fakeCron();
    const log = logger();
    startScheduler({
      env: { ...ENABLED, SCHEDULER_CATCHUP_MINUTES: '0' },
      cron,
      buildTasks: () => ({ evening: jest.fn(), morning: jest.fn(), catchUp: jest.fn() }),
      logger: log,
      runWithRole,
    });

    expect(cron.jobs.map(({ expression }) => expression)).toEqual(['0 21 * * *', '30 4 * * *']);
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining('catch-up off'));
  });

  test('a catch-up with nothing to do logs nothing', async () => {
    const cron = fakeCron();
    const log = logger();
    const tasks = { evening: jest.fn(), morning: jest.fn(), catchUp: jest.fn(async () => ({ ok: true, failures: [], date: null })) };
    startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });
    log.log.mockClear();

    await cron.jobs[2].fn();

    expect(tasks.catchUp).toHaveBeenCalledTimes(1);
    expect(runWithRole).toHaveBeenCalledWith('write', expect.any(Function));
    expect(log.log).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  test('a catch-up that sent something logs the outcome', async () => {
    const cron = fakeCron();
    const log = logger();
    const tasks = {
      evening: jest.fn(),
      morning: jest.fn(),
      catchUp: jest.fn(async () => ({ ok: true, failures: [], date: '2026-11-30' })),
    };
    startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    await cron.jobs[2].fn();
    expect(log.log).toHaveBeenCalledWith(expect.stringMatching(/^\[scheduler\] catchUp run finished ok/));
  });

  test('the evening run waits for a catch-up instead of being skipped', async () => {
    const cron = fakeCron();
    const log = logger();
    let finishCatchUp;
    const tasks = {
      evening: jest.fn(async () => ({ ok: true, failures: [] })),
      morning: jest.fn(),
      catchUp: jest.fn(() => new Promise((resolve) => (finishCatchUp = resolve))),
    };
    const scheduler = startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    const catchUp = scheduler.runNow('catchUp');
    const evening = scheduler.runNow('evening');
    await Promise.resolve();
    expect(tasks.evening).not.toHaveBeenCalled();

    finishCatchUp({ ok: true, failures: [], date: null });
    await catchUp;
    await expect(evening).resolves.toEqual({ ok: true, failures: [] });
    expect(tasks.evening).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  test('a catch-up while the evening run is going is skipped quietly', async () => {
    const cron = fakeCron();
    const log = logger();
    let finishEvening;
    const tasks = {
      evening: jest.fn(() => new Promise((resolve) => (finishEvening = resolve))),
      morning: jest.fn(),
      catchUp: jest.fn(),
    };
    const scheduler = startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    const evening = scheduler.runNow('evening');
    await expect(scheduler.runNow('catchUp')).resolves.toBeNull();
    expect(tasks.catchUp).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();

    finishEvening({ ok: true, failures: [] });
    await evening;
  });

  test('runs each task with the write DB role and logs the outcome', async () => {
    const cron = fakeCron();
    const log = logger();
    const tasks = {
      evening: jest.fn(async () => ({ ok: true, failures: [] })),
      morning: jest.fn(async () => ({ ok: false, failures: ['email 2026-11-11: status failed'] })),
    };
    startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    await cron.jobs[0].fn();
    await cron.jobs[1].fn();

    expect(runWithRole).toHaveBeenCalledTimes(2);
    expect(runWithRole.mock.calls.every(([role]) => role === 'write')).toBe(true);
    expect(log.log).toHaveBeenCalledWith(expect.stringMatching(/^\[scheduler\] evening run finished ok/));
    expect(log.error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[scheduler\] morning run finished with 1 failure\(s\).*email 2026-11-11: status failed$/)
    );
  });

  test('a thrown error is caught and logged', async () => {
    const cron = fakeCron();
    const log = logger();
    const tasks = { evening: jest.fn().mockRejectedValue(new Error('boom')), morning: jest.fn() };
    startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    await expect(cron.jobs[0].fn()).resolves.toEqual({ ok: false, failures: ['boom'] });
    expect(log.error).toHaveBeenCalledWith('[scheduler] evening run FAILED: boom');
  });

  test('skips a run while another is still going', async () => {
    const cron = fakeCron();
    const log = logger();
    let finish;
    const tasks = {
      evening: jest.fn(() => new Promise((resolve) => (finish = resolve))),
      morning: jest.fn(async () => ({ ok: true, failures: [] })),
    };
    const scheduler = startScheduler({ env: ENABLED, cron, buildTasks: () => tasks, logger: log, runWithRole });

    const evening = scheduler.runNow('evening');
    await expect(scheduler.runNow('morning')).resolves.toBeNull();
    expect(tasks.morning).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith('[scheduler] morning run skipped: the evening run is still going');

    finish({ ok: true, failures: [] });
    await evening;
    await scheduler.runNow('morning');
    expect(tasks.morning).toHaveBeenCalledTimes(1);
  });

  test('stop() stops every job', () => {
    const cron = fakeCron();
    const scheduler = startScheduler({
      env: ENABLED,
      cron,
      buildTasks: () => ({ evening: jest.fn(), morning: jest.fn() }),
      logger: logger(),
      runWithRole,
    });
    scheduler.stop();
    expect(cron.jobs.every((job) => job.stop.mock.calls.length === 1)).toBe(true);
  });
});
