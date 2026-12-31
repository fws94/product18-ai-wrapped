import { WrappedError } from './model.js';

export function timestamp(value: unknown): string | null {
  // Ambiguous local timestamps cannot be attributed consistently on different machines.
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const isoDay = value.slice(0, 10);
  return new Date(isoDay).toISOString().slice(0, 10) === isoDay ? new Date(ms).toISOString() : null;
}

/** Gregorian wall clock for the requested zone. Compare the local year of each fact
 * directly, including sub-second timestamps, without rounding the end of December. */
export function clock(zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone, calendar: 'gregory', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  } catch {
    throw new WrappedError('invalid_arguments');
  }
  return (utc: string | Date) => {
    const [date, time] = formatter.format(typeof utc === 'string' ? new Date(utc) : utc).split(' ');
    return {
      date, time, year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)),
      hour: Number(time.slice(0, 2)),
    };
  };
}

export function defaultYear(zone?: string, now = new Date()) {
  const { year, month } = clock(zone)(now);
  return month <= 2 ? year - 1 : year;
}
