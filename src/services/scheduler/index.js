const { getSchedulerConfig, timeToCron, minutesToCron } = require('../../config/scheduler');

const CATCH_UP = 'catchUp';

const errorMessage = (error) => (error && error.message) || String(error);

/**
 * Starts the in-app scheduler: the evening and morning runs from ./tasks.js,
 * on node-cron in SEND_TIMEZONE (Europe/London by default), so clock changes
 * don't move them, plus the catch-up every SCHEDULER_CATCHUP_MINUTES.
 *
 * Why the catch-up: node-cron's timers don't count time the machine is
 * asleep, and it drops a run that fires more than a second late. After a
 * suspend across 21:00 both daily runs fire hours late and are dropped. The
 * catch-up's short interval means it runs again within minutes of waking.
 *
 * Safeguards:
 * - off unless SCHEDULER_ENABLED=true; SEND_MODE still decides live vs dry-run;
 * - a config problem, or a module that fails to load (e.g. node-cron not
 *   installed), logs "not started" and returns `null` instead of throwing, so
 *   the API keeps serving;
 * - every run uses the write DB pool (runWithDatabaseRole), leaving the API on
 *   the read-only pool, and never closes a pool;
 * - one run at a time: a run that starts while another is going is skipped,
 *   except that the evening/morning run waits for a catch-up to finish;
 * - a catch-up with nothing to do logs nothing;
 * - every error is caught and logged; nothing reaches the process.
 *
 * Only one copy of the app should have SCHEDULER_ENABLED=true.
 *
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {{ log: Function, error: Function }} [options.logger]
 * @param {{ schedule: Function }} [options.cron] node-cron, for tests
 * @param {Function} [options.buildTasks] ./tasks buildScheduledTasks, for tests
 * @param {Function} [options.runWithRole] config/env runWithDatabaseRole, for tests
 * @returns {{ stop: () => void, runNow: (name: 'evening'|'morning'|'catchUp') => Promise<object|null> } | null}
 */
const startScheduler = ({ env = process.env, logger = console, cron, buildTasks, runWithRole } = {}) => {
  let config;
  let tasks;
  try {
    config = getSchedulerConfig(env);
    if (!config.enabled) {
      logger.log('[scheduler] off (set SCHEDULER_ENABLED=true to run the daily sends from this app)');
      return null;
    }
    // Loaded here, not as parameter defaults, so a missing or broken module
    // logs NOT STARTED instead of crashing the API.
    cron = cron || require('node-cron');
    buildTasks = buildTasks || require('./tasks').buildScheduledTasks;
    runWithRole = runWithRole || require('../../config/env').runWithDatabaseRole;
    tasks = buildTasks(env, config, logger);
  } catch (error) {
    logger.error(`[scheduler] NOT STARTED: ${errorMessage(error)}`);
    return null;
  }

  // One run at a time. `running` is { name, promise } while a run is going.
  let running = null;

  const execute = async (name) => {
    const quiet = name === CATCH_UP;
    const started = Date.now();
    if (!quiet) {
      logger.log(`[scheduler] ${name} run started`);
    }
    try {
      const result = await runWithRole('write', () => tasks[name]());
      if (quiet && result.ok && !result.date) {
        return result; // nothing was due: no log every few minutes
      }
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (result.ok) {
        logger.log(`[scheduler] ${name} run finished ok (${seconds}s)`);
      } else {
        logger.error(
          `[scheduler] ${name} run finished with ${result.failures.length} failure(s) (${seconds}s): ${result.failures.join('; ')}`
        );
      }
      return result;
    } catch (error) {
      logger.error(`[scheduler] ${name} run FAILED: ${errorMessage(error)}`);
      return { ok: false, failures: [errorMessage(error)] };
    }
  };

  const run = async (name) => {
    // A catch-up is short: the evening or morning run waits for it instead of
    // being skipped, since they can fall on the same minute.
    while (name !== CATCH_UP && running && running.name === CATCH_UP) {
      await running.promise;
    }
    if (running) {
      // A skipped catch-up is harmless: the next one checks again.
      if (name !== CATCH_UP) {
        logger.error(`[scheduler] ${name} run skipped: the ${running.name} run is still going`);
      }
      return null;
    }
    const current = { name, promise: execute(name) };
    running = current;
    try {
      return await current.promise;
    } finally {
      if (running === current) {
        running = null;
      }
    }
  };

  const options = { timezone: config.timeZone };
  const jobs = [
    cron.schedule(timeToCron(config.eveningTime), () => run('evening'), { ...options, name: 't4t-evening' }),
    cron.schedule(timeToCron(config.morningTime), () => run('morning'), { ...options, name: 't4t-morning' }),
  ];
  if (config.catchUpMinutes > 0) {
    jobs.push(
      cron.schedule(minutesToCron(config.catchUpMinutes), () => run(CATCH_UP), { ...options, name: 't4t-catch-up' })
    );
  }
  logger.log(
    `[scheduler] on: evening run ${config.eveningTime}, morning run ${config.morningTime} (${config.timeZone})` +
      `${config.catchUpMinutes > 0 ? `, catch-up every ${config.catchUpMinutes} min` : ', catch-up off'}` +
      `${config.castos ? `, Castos ${config.castosPodcast} show ${config.castosDays} day(s) ahead` : ', Castos off'}`
  );

  return {
    stop: () => jobs.forEach((job) => job.stop()),
    runNow: (name) => run(name),
  };
};

module.exports = { startScheduler };
