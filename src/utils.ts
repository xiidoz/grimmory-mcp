import { CHARACTER_LIMIT } from './constants.js';

/**
 * Strip HTML tags from a string, returning plain text.
 * Replaces <br> and block-level tags with newlines.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|h[1-6]|li|tr|blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

let logging = true;

/** Turn the log off, for the commands, which tell the user what happened in words of their own. */
export function setLogging(on: boolean): void {
  logging = on;
}

/**
 * Log an error message to stderr. Never write to stdout: on a stdio server
 * it carries the protocol.
 */
export function logError(message: string): void {
  if (logging) process.stderr.write(`[grimmory-mcp:error] ${message}\n`);
}

/**
 * Log an info message to stderr.
 */
export function logInfo(message: string): void {
  if (logging) process.stderr.write(`[grimmory-mcp] ${message}\n`);
}

/**
 * Cut plain text at the last line break that fits and say so. Only for prose
 * and markdown: JSON goes through {@link fitJson}.
 */
export function truncateText(text: string, limit: number = CHARACTER_LIMIT): string {
  if (text.length <= limit) {
    return text;
  }
  const note = '\n\n… (output shortened to stay within the size limit)';
  const room = Math.max(0, limit - note.length);
  const cut = text.lastIndexOf('\n', room);
  return text.slice(0, cut > room / 2 ? cut : room) + note;
}

const SHORTENED = '… [shortened]';

/** Copy `value`, cutting every string longer than `max` characters. */
function shortenStrings(value: unknown, max: number): unknown {
  if (typeof value === 'string') {
    return value.length > max ? value.slice(0, max) + SHORTENED : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => shortenStrings(item, max));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortenStrings(item, max)]));
  }
  return value;
}

/** A value with its compact JSON, which fits the size limit. */
export interface FittedValue<T> {
  value: T;
  json: string;
}

/**
 * The value, or a copy with long strings shortened, whose compact JSON fits in `limit` characters; undefined when not
 * even the shortened copy fits. The JSON itself is never cut.
 */
export function fitValue<T>(value: T, limit: number = CHARACTER_LIMIT): FittedValue<T> | undefined {
  const json = JSON.stringify(value) ?? 'null';
  if (json.length <= limit) return { value, json };
  for (let max = 4000; max >= 100; max = Math.floor(max / 2)) {
    const shortened = shortenStrings(value, max) as T;
    const text = JSON.stringify(shortened);
    if (text.length <= limit) return { value: shortened, json: text };
  }
  return undefined;
}

/**
 * The largest number of leading items of a list whose rendering fits: `fits(count)` tells whether the first `count`
 * items fit, and turns false as `count` grows. 0 when not even one item fits.
 */
export function fitCount(total: number, fits: (count: number) => boolean): number {
  if (fits(total)) return total;
  let low = 1;
  let high = total - 1;
  let best = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Find how many leading items of a list fit: `build(count)` renders the first
 * `count` items (with a note about the rest) and must grow with `count`.
 * Returns the rendering of the largest count that fits in `limit`.
 */
export function fitItems(total: number, build: (count: number) => string, limit: number = CHARACTER_LIMIT): string {
  return build(fitCount(total, (count) => build(count).length <= limit));
}

/**
 * Map over items with at most `limit` calls running at once, keeping order.
 */
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** "1", "1 and 2", "1, 2 and 3". */
export function andList(items: readonly (number | string)[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
