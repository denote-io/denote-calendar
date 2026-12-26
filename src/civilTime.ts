export interface CivilDate {
  year: number;
  month: number;
  day: number;
}

export interface CivilDateTime extends CivilDate {
  hour: number;
  minute: number;
  second: number;
}

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_FORMATTERS = 64;
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

/** Days since 1970-01-01 in the proleptic Gregorian calendar. */
export function daysFromCivil({ year, month, day }: CivilDate): number {
  const shifted = month <= 2 ? year - 1 : year;
  const era = Math.floor(shifted / 400);
  const yearOfEra = shifted - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

export function civilFromDays(days: number): CivilDate {
  const shifted = days + 719_468;
  const era = Math.floor(shifted / 146_097);
  const dayOfEra = shifted - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1_460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365,
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153);
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9;
  return {
    year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day: dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1,
  };
}

/** Day of the week of a day number, with 0 for Sunday. */
export function weekdayOf(days: number): number {
  return (((days + 4) % 7) + 7) % 7;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function addDays(date: CivilDate, days: number): CivilDate {
  return civilFromDays(daysFromCivil(date) + days);
}

export function isoDate({ year, month, day }: CivilDate): string {
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
}

export function parseIsoDate(value: string): CivilDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return isCivilDate(date) ? date : null;
}

export function isCivilDate({ year, month, day }: CivilDate): boolean {
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Milliseconds of a wall-clock time read as if it were UTC. */
export function localMs(local: CivilDateTime): number {
  return daysFromCivil(local) * DAY_MS + local.hour * HOUR_MS + local.minute * 60_000 + local.second * 1_000;
}

export function midnight(date: CivilDate): CivilDateTime {
  return { ...date, hour: 0, minute: 0, second: 0 };
}

export function two(value: number): string {
  return String(value).padStart(2, "0");
}

export function isTimeZone(zone: string): boolean {
  if (zone.length === 0 || zone.length > 80) return false;
  try {
    formatter(zone);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export function systemTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Wall-clock time of an instant in an IANA time zone. */
export function zonedDateTime(instant: number, zone: string): CivilDateTime {
  const parts = new Map(formatter(zone).formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.get(type));
  return {
    year: part("year"), month: part("month"), day: part("day"),
    hour: part("hour"), minute: part("minute"), second: part("second"),
  };
}

/**
 * Instant of a wall-clock time in an IANA time zone. As RFC 5545 asks, a time
 * that occurs twice is the first occurrence, and a time skipped by a clock
 * change uses the offset in effect before it.
 */
export function resolveLocal(local: CivilDateTime, zone: string): number {
  const naive = localMs(local);
  if (zone === "UTC") return naive;
  const before = offsetAt(naive - 36 * HOUR_MS, zone);
  const after = offsetAt(naive + 36 * HOUR_MS, zone);
  if (before === after) return naive - before;
  const matches = [naive - before, naive - after].filter(
    (instant) => localMs(zonedDateTime(instant, zone)) === naive,
  );
  return matches.length > 0 ? Math.min(...matches) : naive - before;
}

function offsetAt(instant: number, zone: string): number {
  return localMs(zonedDateTime(instant, zone)) - Math.floor(instant / 1_000) * 1_000;
}

function formatter(zone: string): Intl.DateTimeFormat {
  let format = FORMATTERS.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, calendar: "gregory", numberingSystem: "latn", year: "numeric",
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      second: "2-digit", hourCycle: "h23",
    });
    if (FORMATTERS.size >= MAX_FORMATTERS) {
      const oldest = FORMATTERS.keys().next().value;
      if (oldest !== undefined) FORMATTERS.delete(oldest);
    }
    FORMATTERS.set(zone, format);
  }
  return format;
}
