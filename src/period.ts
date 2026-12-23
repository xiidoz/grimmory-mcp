/**
 * Grimmory MCP Server - Periods and time zones
 *
 * The periods that Grimmory's reading statistics take, and the time zone in which their days and hours count.
 */

export interface Period {
  kind: 'all' | 'year' | 'month' | 'week';
  /** As Grimmory takes it: "all", "2026", "2026-12" or "2026-W52". */
  text: string;
}

const DAY_MS = 86_400_000;

/** The Monday on which an ISO week such as "2026-W52" begins, as "2026-12-21"; undefined when there is no such week. */
export function mondayOf(week: string): string | undefined {
  const match = /^([1-9]\d{3})-W(\d\d)$/.exec(week);
  if (!match) return undefined;
  const year = Number(match[1]);
  // The first week of a year is the one with 4 January, and a week belongs to the year of its Thursday.
  const fourth = Date.UTC(year, 0, 4);
  const monday = fourth + ((Number(match[2]) - 1) * 7 - ((new Date(fourth).getUTCDay() + 6) % 7)) * DAY_MS;
  return new Date(monday + 3 * DAY_MS).getUTCFullYear() === year ? new Date(monday).toISOString().slice(0, 10) : undefined;
}

/** The period a text names, or undefined when there is no such period. */
export function parsePeriod(text: string): Period | undefined {
  if (text === 'all') return { kind: 'all', text };
  if (/^[1-9]\d{3}$/.test(text)) return { kind: 'year', text };
  if (/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(text)) return { kind: 'month', text };
  return mondayOf(text) ? { kind: 'week', text } : undefined;
}

/**
 * The name of a time zone as Grimmory takes it, which minds the case; undefined for an unknown zone. Node.js knows some
 * zones under an older name, such as Asia/Calcutta for Asia/Kolkata: these keep the name given.
 */
export function timeZoneName(name: string): string | undefined {
  try {
    const known = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
    return known.toLowerCase() === name.toLowerCase() ? known : name;
  } catch {
    return undefined;
  }
}

/** The time zone of the computer or of the TZ variable; UTC when Node.js does not know it. */
export function serverTimeZone(): string {
  const own = new Intl.DateTimeFormat().resolvedOptions().timeZone as string | undefined;
  return (own && timeZoneName(own)) || 'UTC';
}

/** Turns a moment into the time of a zone with its offset, such as "2026-12-24T18:30:00+01:00". */
export function localClock(timeZone: string): (moment: Date) => string {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'longOffset',
  });
  return (moment) => {
    const part = Object.fromEntries(format.formatToParts(moment).map(({ type, value }) => [type, value]));
    // The offset comes as "GMT+01:00", and as "GMT" alone for UTC.
    const offset = part.timeZoneName!.slice('GMT'.length) || '+00:00';
    return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}${offset}`;
  };
}
