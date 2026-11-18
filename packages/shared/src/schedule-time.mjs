const dayMs = 86_400_000;
const formatters = new Map();

export function validDate(date) {
  if (typeof date !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(date)) return false;
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date;
}

export function validTime(time) {
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function shiftDate(date, days) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

function formatter(zone) {
  if (!formatters.has(zone))
    formatters.set(
      zone,
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        calendar: 'iso8601',
        numberingSystem: 'latn',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    );
  return formatters.get(zone);
}

function wallTime(stamp, zone) {
  const parts = Object.fromEntries(
    formatter(zone)
      .formatToParts(stamp)
      .map(({ type, value }) => [type, value]),
  );
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
}

export function dateInZone(stamp, zone) {
  return wallTime(stamp, zone).slice(0, 10);
}

function localInstant(date, time, zone, end = false) {
  const wall = Date.parse(date + 'T' + time + 'Z');
  // Sampling either side of a clock change yields both offsets. A repeated
  // start time runs once, while a skipped time moves forward by the gap.
  const offsets = new Set(
    [-dayMs, 0, dayMs].map((offset) => {
      const sample = wall + offset;
      return Date.parse(wallTime(sample, zone) + 'Z') - sample;
    }),
  );
  const candidates = [...offsets].map((offset) => wall - offset).sort((a, b) => a - b);
  const matching = candidates.filter((stamp) => Date.parse(wallTime(stamp, zone) + 'Z') === wall);
  return (
    (end ? matching.at(-1) : matching[0]) ??
    candidates.find((stamp) => Date.parse(wallTime(stamp, zone) + 'Z') > wall) ??
    candidates.at(-1)
  );
}

export function occurrenceFrom(rule, startDate) {
  let date = startDate;
  if (rule.repeat === 'once') {
    if (rule.date < startDate) return null;
    date = rule.date;
  } else if (rule.repeat !== 'daily') {
    const days = rule.repeat === 'weekdays' ? [1, 2, 3, 4, 5] : rule.weekdays;
    for (let offset = 0; offset < 7; offset++, date = shiftDate(date, 1)) {
      const weekday = new Date(date).getUTCDay() || 7;
      if (days.includes(weekday)) break;
    }
  }
  const at =
    rule.repeat === 'once' && Number.isFinite(rule.at)
      ? rule.at
      : localInstant(date, rule.time, rule.timeZone);
  const end = localInstant(date, rule.until, rule.timeZone, true) + 60_000;
  return { date, at, end: dateInZone(at, rule.timeZone) === date ? Math.max(at + 60_000, end) : at };
}

export function firstOccurrence(rule, now, lastDate) {
  const today = dateInZone(now, rule.timeZone);
  const startDate = lastDate && lastDate >= today ? shiftDate(lastDate, 1) : today;
  const next = occurrenceFrom(rule, startDate);
  return next && next.at < now ? occurrenceFrom(rule, shiftDate(next.date, 1)) : next;
}
