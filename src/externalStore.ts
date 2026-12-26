import { DAY_MS } from "./civilTime";
import { cleanText, utf8Length, type CalendarOccurrence } from "./icalendar";

export const EXTERNAL_EVENTS_KEY = "external-events";
/** Denote stores at most 256 KiB in one value; the margin covers its own encoding. */
export const STORED_BYTES_LIMIT = 240 * 1024;
const MAX_NOTICES = 16;
const MAX_NOTICE_LENGTH = 240;

export interface ExternalEvents {
  fetchedAt: number;
  from: number;
  to: number;
  truncated: boolean;
  notices: string[];
  occurrences: CalendarOccurrence[];
}

/** Occurrences that share their text are one series; `o` holds start and end pairs, in days or seconds. */
interface StoredSeries {
  u: string;
  t: string;
  l: string;
  d: 0 | 1;
  o: number[];
}

export interface StoredEvents {
  v: 1;
  fetchedAt: number;
  from: number;
  to: number;
  truncated: boolean;
  notices: string[];
  series: StoredSeries[];
}

/**
 * Packs occurrences for plugin storage. When they do not fit, the ones that
 * start last are left out and a notice says so.
 */
export function encodeEvents(
  events: ExternalEvents,
  limit: number = STORED_BYTES_LIMIT,
): { value: StoredEvents; stored: number } {
  const value: StoredEvents = {
    v: 1,
    fetchedAt: events.fetchedAt,
    from: events.from,
    to: events.to,
    truncated: events.truncated,
    notices: events.notices.slice(0, MAX_NOTICES - 1).map((notice) => cleanText(notice, MAX_NOTICE_LENGTH)),
    series: [],
  };
  const occurrences = [...events.occurrences].sort((left, right) => sortKey(left) - sortKey(right));
  const index = new Map<string, StoredSeries>();
  let bytes = utf8Length(JSON.stringify(value)) + MAX_NOTICE_LENGTH + 16;
  let stored = 0;
  for (const occurrence of occurrences) {
    const { uid, title, location, allDay } = occurrence;
    const scale = allDay ? 1 : 1_000;
    const pair = [Math.floor(occurrence.start / scale), Math.floor(occurrence.end / scale)];
    const key = JSON.stringify([uid, title, location, allDay]);
    let series = index.get(key);
    let cost = pair.join(",").length + 1;
    if (!series) {
      series = { u: uid, t: title, l: location, d: allDay ? 1 : 0, o: [] };
      cost += utf8Length(JSON.stringify(series)) + 1;
    }
    if (bytes + cost > limit) break;
    if (series.o.length === 0) {
      index.set(key, series);
      value.series.push(series);
    }
    series.o.push(...pair);
    bytes += cost;
    stored += 1;
  }
  if (stored < occurrences.length) {
    value.truncated = true;
    value.notices.push(
      `Plugin storage holds the first ${stored} of ${occurrences.length} occurrences; the latest ones were left out.`,
    );
  }
  return { value, stored };
}

/** Reads a stored value back, or returns null when it is not one this version wrote. */
export function decodeEvents(value: unknown): ExternalEvents | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const { fetchedAt, from, to, truncated, notices, series } = value;
  if (
    !isInteger(fetchedAt) || !isInteger(from) || !isInteger(to) ||
    typeof truncated !== "boolean" || !isStrings(notices) || !Array.isArray(series)
  ) {
    return null;
  }
  const occurrences: CalendarOccurrence[] = [];
  for (const entry of series) {
    if (
      !isRecord(entry) || typeof entry.u !== "string" || typeof entry.t !== "string" ||
      typeof entry.l !== "string" || (entry.d !== 0 && entry.d !== 1) || !isIntegers(entry.o) ||
      entry.o.length % 2 !== 0
    ) {
      return null;
    }
    const scale = entry.d === 1 ? 1 : 1_000;
    for (let index = 0; index < entry.o.length; index += 2) {
      const start = entry.o[index] ?? 0;
      const end = entry.o[index + 1] ?? 0;
      if (end < start) return null;
      occurrences.push({
        uid: entry.u, title: entry.t, location: entry.l, allDay: entry.d === 1,
        start: start * scale, end: end * scale,
      });
    }
  }
  occurrences.sort((left, right) => sortKey(left) - sortKey(right));
  return { fetchedAt, from, to, truncated, notices, occurrences };
}

function sortKey(occurrence: CalendarOccurrence): number {
  return occurrence.allDay ? occurrence.start * DAY_MS : occurrence.start;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isInteger(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

function isIntegers(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isInteger);
}
