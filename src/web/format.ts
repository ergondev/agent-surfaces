/** Pure helpers for ids, times and charts. */

/**
 * Encode one part of a DOM id without loss. A letter or a digit stays as it is, and any other
 * character becomes `_<hex>_`. So two different ids (`a.b` and `a_b`, or `Иван` and `Олег`) never
 * share a DOM id, and `-` is free to join the parts.
 */
export function encodeIdPart(part: string): string {
  return part.replace(/[^a-zA-Z0-9]/gu, (ch) => `_${ch.codePointAt(0)!.toString(16)}_`);
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/** A moment from the data. `precision` tells how exact its text is. */
export interface Moment {
  readonly time: number;
  readonly precision: 'year' | 'month' | 'day' | 'time';
}

const ISO_RE =
  /^(\d{4})(?:-(\d\d)(?:-(\d\d)(?:[T ](\d\d:\d\d)(?::(\d\d)(?:[.,](\d+))?)?(Z|[+-]\d\d:?\d\d)?)?)?)?$/i;

/**
 * Read a text in the ISO 8601 format, for example `2026-12-25T10:00:00Z` or `2026-12-25`.
 *
 * `Date.parse` alone also finds a date in `Sprint 12` or in `2026-02-31`. The person would see a
 * date that is not in the data. A date with no time starts at midnight of the person, so it stays
 * the same day in every time zone.
 */
export function parseMoment(text: string): Moment | null {
  const match = ISO_RE.exec(text.trim());
  if (!match) {
    return null;
  }
  const [, year, month, day, clock = '00:00', second = '00', fraction = '', zone = ''] = match;
  const date = `${year}-${month ?? '01'}-${day ?? '01'}`;
  if (new Date(`${date}T00:00:00Z`).getUTCDate() !== Number(day ?? 1)) {
    return null;
  }
  const offset = zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone.toUpperCase();
  const millisecond = fraction.slice(0, 3).padEnd(3, '0');
  const time = Date.parse(`${date}T${clock}:${second}.${millisecond}${offset}`);
  if (Number.isNaN(time)) {
    return null;
  }
  const precision = match[4] ? 'time' : day ? 'day' : month ? 'month' : 'year';
  return { time, precision };
}

const MOMENT_STYLES: Readonly<Record<Moment['precision'], Intl.DateTimeFormatOptions>> = {
  year: { year: 'numeric' },
  month: { year: 'numeric', month: 'short' },
  day: { dateStyle: 'medium' },
  time: { dateStyle: 'medium', timeStyle: 'short' },
};

/**
 * Show a moment in the language and the time zone of the person. A text that is not a date stays
 * as it is, so the person still sees what the data holds.
 */
export function formatMoment(iso: string, language?: string): string {
  const moment = parseMoment(iso);
  if (!moment) {
    return iso;
  }
  const { time, precision } = moment;
  const format = (lang: string | undefined) =>
    reuse(
      `${precision}:${lang}`,
      () => new Intl.DateTimeFormat(lang, MOMENT_STYLES[precision]),
    ).format(time);
  return withLanguage(language, format) ?? iso;
}

const DAY = 86_400_000;
const CLOCK_STEPS: readonly (readonly [Intl.RelativeTimeFormatUnit, size: number, limit: number])[] = [
  ['second', 1_000, 60_000],
  ['minute', 60_000, 3_600_000],
  ['hour', 3_600_000, DAY],
];

/** `5 minutes ago`, `tomorrow` or `in 2 years`, in the language of the person. */
export function formatRelative(moment: Moment, now: number, language?: string): string {
  const [value, unit, numeric] = measureDistance(moment, now);
  const format = (lang: string | undefined) =>
    reuse(
      `relative:${numeric}:${lang}`,
      () => new Intl.RelativeTimeFormat(lang, { numeric }),
    ).format(value, unit);
  return withLanguage(language, format) ?? formatDuration(Math.abs(moment.time - now));
}

/**
 * Words such as `tomorrow` and `next year` name a day or a year of the calendar. So these come only
 * from a calendar. A longer distance is a rounded number, for example `in 2 years`.
 */
function measureDistance(
  { time, precision }: Moment,
  now: number,
): readonly [number, Intl.RelativeTimeFormatUnit, 'auto' | 'always'] {
  const to = new Date(time);
  const from = new Date(now);
  const years = to.getFullYear() - from.getFullYear();
  const months = years * 12 + to.getMonth() - from.getMonth();
  if (precision === 'year') {
    return [years, 'year', 'auto'];
  }
  if (precision === 'month' && Math.abs(months) < 12) {
    return [months, 'month', 'auto'];
  }
  const distance = time - now;
  const step = CLOCK_STEPS.find(([, , limit]) => Math.abs(distance) < limit);
  if (precision === 'time' && step) {
    return [Math.trunc(distance / step[1]), step[0], 'auto'];
  }
  const days = dayNumber(to) - dayNumber(from);
  if (Math.abs(days) < 30) {
    return [days, 'day', 'auto'];
  }
  const roundMonths = Math.round(days / 30.44);
  return Math.abs(roundMonths) < 12
    ? [roundMonths, 'month', 'always']
    : [Math.round(days / 365.25), 'year', 'always'];
}

/** The days of the calendar on the wall of the person, one number for each. */
const dayNumber = (date: Date): number =>
  Math.floor((date.getTime() - date.getTimezoneOffset() * 60_000) / DAY);

/** A formatter is slow to make, and a surface can hold hundreds of clocks that run each second. */
const formatters = new Map<string, unknown>();

function reuse<T>(name: string, create: () => T): T {
  // The time zone of a device can change while the page is open.
  const id = `${name}:${new Date().getTimezoneOffset()}`;
  let formatter = formatters.get(id) as T | undefined;
  if (!formatter) {
    formatter = create();
    formatters.set(id, formatter);
  }
  return formatter;
}

/** Use the language of the document. A wrong language tag or a missing `Intl` part is not an error. */
function withLanguage<T>(
  language: string | undefined,
  run: (language: string | undefined) => T,
): T | null {
  for (const candidate of language ? [language, undefined] : [undefined]) {
    try {
      return run(candidate);
    } catch {
      // Try the language of the platform.
    }
  }
  return null;
}

/** The number of points that a sparkline draws. Its picture is 100 units wide. */
const SPARKLINE_POINTS = 512;

/**
 * The points of a sparkline on a 100 x 24 picture.
 *
 * A long series is cut into equal parts, and each part gives its lowest and its highest value. So a
 * single spike among thousands of values is always visible, and it stays at its own place.
 */
export function sparklinePoints(values: readonly number[]): string {
  const count = values.length;
  if (count === 0) {
    return '';
  }
  let min = values[0]!;
  let max = values[0]!;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  // The distance between two very large numbers can be more than a number can hold.
  const scale = Number.isFinite(max - min) ? 1 : 0.5;
  const span = max * scale - min * scale || 1;
  const point = (index: number) => {
    const x = count === 1 ? 50 : (index / (count - 1)) * 100;
    const y = 20 - ((values[index]! * scale - min * scale) / span) * 16;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };
  return sampleIndices(values).map(point).join(' ');
}

function sampleIndices(values: readonly number[]): number[] {
  const count = values.length;
  if (count <= SPARKLINE_POINTS) {
    return Array.from(values, (_, index) => index);
  }
  const buckets = SPARKLINE_POINTS / 2;
  const picked = new Set<number>([0]);
  for (let bucket = 0; bucket < buckets; bucket++) {
    const from = Math.floor((bucket * count) / buckets);
    const to = Math.floor(((bucket + 1) * count) / buckets);
    let low = from;
    let high = from;
    for (let i = from + 1; i < to; i++) {
      if (values[i]! < values[low]!) low = i;
      if (values[i]! > values[high]!) high = i;
    }
    picked.add(Math.min(low, high));
    picked.add(Math.max(low, high));
  }
  picked.add(count - 1);
  return Array.from(picked);
}
