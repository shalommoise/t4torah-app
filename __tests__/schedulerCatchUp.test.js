const { catchUpDate, needsCatchUp, MAX_CATCH_UP_ATTEMPTS } = require('../src/services/scheduler/catchUp');

describe('catchUpDate', () => {
  test.each([
    // GMT
    ['2026-11-30T06:05:00Z', '2026-11-30'],
    ['2026-11-30T00:10:00Z', '2026-11-30'],
    ['2026-11-30T20:59:00Z', '2026-11-30'],
    ['2026-11-30T21:00:00Z', '2026-12-01'],
    ['2026-11-30T23:59:00Z', '2026-12-01'],
    // BST: 21:00 London is 20:00 UTC; 23:30 UTC is already the next day in London
    ['2026-07-01T19:59:00Z', '2026-07-01'],
    ['2026-07-01T20:00:00Z', '2026-07-02'],
    ['2026-07-01T23:30:00Z', '2026-07-02'],
  ])('at %s the due email is %s', (instant, date) => {
    expect(catchUpDate(new Date(instant), '21:00', 'Europe/London')).toBe(date);
  });

  test('follows the configured evening time', () => {
    expect(catchUpDate(new Date('2026-11-30T20:30:00Z'), '20:15', 'Europe/London')).toBe('2026-12-01');
  });
});

describe('needsCatchUp', () => {
  test.each([
    [undefined, true],
    [{ status: 'failed', attempts: 1 }, true],
    [{ status: 'failed', attempts: MAX_CATCH_UP_ATTEMPTS - 1 }, true],
    [{ status: 'failed', attempts: MAX_CATCH_UP_ATTEMPTS }, false],
    [{ status: 'sent', attempts: 1 }, false],
    [{ status: 'claimed', attempts: 1 }, false],
  ])('%j → %s', (row, expected) => {
    expect(needsCatchUp(row)).toBe(expected);
  });
});
