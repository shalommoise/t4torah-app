// Decisions for the catch-up run (see ./tasks.js). The evening and morning
// runs each fire once a day, so a laptop asleep at both times misses the email
// for a day. The catch-up runs every few minutes and sends that email if
// send_log shows it never went out.

const { londonToday, addDays, zonedTimeToUtc } = require('../../utils/londonDate');

// Retries of a failed send made by the catch-up stop once send_log counts this
// many attempts, so a lasting failure doesn't leave a Mailchimp draft every few
// minutes. The morning run still retries it.
const MAX_CATCH_UP_ATTEMPTS = 3;

/**
 * The date whose email should already have gone out at `now`: tomorrow once
 * the evening run time has passed (the evening run sends it), otherwise today.
 *
 * @param {Date} now
 * @param {string} eveningTime HH:MM
 * @param {string} [timeZone]
 * @returns {string} YYYY-MM-DD
 */
const catchUpDate = (now, eveningTime, timeZone) => {
  const today = londonToday(now);
  return now >= zonedTimeToUtc(today, eveningTime, timeZone) ? addDays(today, 1) : today;
};

/**
 * Whether the catch-up should send for one send_log key, given its row:
 * never attempted, or failed with retries left. `sent` is done; `claimed` is
 * in progress or needs a person (it may have gone out).
 *
 * @param {{ status: string, attempts: number } | undefined} row
 * @returns {boolean}
 */
const needsCatchUp = (row) => !row || (row.status === 'failed' && row.attempts < MAX_CATCH_UP_ATTEMPTS);

module.exports = { MAX_CATCH_UP_ATTEMPTS, catchUpDate, needsCatchUp };
