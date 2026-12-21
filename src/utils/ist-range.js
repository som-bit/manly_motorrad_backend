import { invalid } from './request-validation.js';

// Report ranges are whole calendar days in India Standard Time (UTC+05:30, no
// daylight saving), both ends inclusive: from=2026-04-01&to=2026-04-30 covers
// 1 April 00:00 IST up to, not including, 1 May 00:00 IST.
export const reportTimeZone = 'Asia/Kolkata';
const istOffsetMs = 5.5 * 3600 * 1000;
const dayMs = 86400000;
export const maxReportDays = 366;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const istToday = (now = new Date()) => new Date(now.getTime() + istOffsetMs).toISOString().slice(0, 10);

function istDay(value, field) {
    const parsed = typeof value === 'string' && datePattern.test(value) ? new Date(value + 'T00:00:00Z') : null;
    if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        invalid(field, 'Use a calendar date as YYYY-MM-DD (India time)');
    }
    return parsed.getTime();
}

// query values are already strings. Without them the range is the last 30 days
// up to today. Returns { fromDate, toDate, from, to }: the two dates as given,
// and the half-open UTC interval [from, to).
export function istRange({ from, to }, now = new Date()) {
    const toDate = to ?? istToday(now);
    const toDay = istDay(toDate, 'to');
    const fromDate = from ?? new Date(toDay - 29 * dayMs).toISOString().slice(0, 10);
    const fromDay = istDay(fromDate, 'from');
    if (toDay < fromDay) invalid('to', 'Must not be before from');
    if ((toDay - fromDay) / dayMs + 1 > maxReportDays) invalid('to', `Use a range of at most ${maxReportDays} days`);
    return { fromDate, toDate, from: new Date(fromDay - istOffsetMs), to: new Date(toDay + dayMs - istOffsetMs) };
}

// "2026-04-01 13:05:09" in India time, for spreadsheets.
export const istTimestamp = date => date ? new Date(date.getTime() + istOffsetMs).toISOString().slice(0, 19).replace('T', ' ') : '';
