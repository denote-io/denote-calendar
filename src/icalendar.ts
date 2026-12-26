import {
  addDays,
  civilFromDays,
  DAY_MS,
  daysFromCivil,
  isCivilDate,
  isTimeZone,
  localMs,
  midnight,
  parseIsoDate,
  resolveLocal,
  two,
  zonedDateTime,
  type CivilDate,
  type CivilDateTime,
} from "./civilTime";
import { parseRule, recurrenceDates, type RecurrenceRule } from "./recurrence";
import { WINDOWS_ZONES } from "./windowsZones";

const MAX_FEED_LENGTH = 5 * 1024 * 1024;
export const MAX_EVENTS = 5_000;
const MAX_OCCURRENCES = 20_000;
const MAX_OCCURRENCES_PER_EVENT = 1_000;
const MAX_STEPS = 2_000_000;
const MAX_EVENT_STEPS = 100_000;
const MAX_TITLE = 200;
const MAX_LOCATION = 120;
const MAX_UID = 200;
const MAX_NOTICES = 12;
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * One occurrence of an event. An all-day occurrence counts `start` and `end`
 * in days since 1970-01-01 with an exclusive end; a timed one in epoch
 * milliseconds.
 */
export interface CalendarOccurrence {
  uid: string;
  title: string;
  location: string;
  allDay: boolean;
  start: number;
  end: number;
}

export interface ParseWindow {
  from: number;
  to: number;
  timeZone: string;
}

export interface ParsedCalendar {
  occurrences: CalendarOccurrence[];
  events: number;
  notices: string[];
  truncated: boolean;
}

export interface CalendarNote {
  date: string;
  title: string;
  path: string;
}

export interface ContentLine {
  name: string;
  parameters: Map<string, string>;
  value: string;
}

interface ClockTime {
  hour: number;
  minute: number;
  second: number;
}

interface TimeValue {
  date: CivilDate;
  time: ClockTime | null;
  utc: boolean;
}

interface EventTime {
  date: CivilDate;
  time: ClockTime | null;
  zone: string;
}

interface Duration {
  days: number;
  ms: number;
}

interface RawEvent {
  uid: string;
  title: string;
  location: string;
  cancelled: boolean;
  start: EventTime | null;
  end: EventTime | null;
  duration: Duration | null;
  rules: string[];
  excluded: EventTime[];
  recurrenceId: EventTime | null;
  thisAndFuture: boolean;
  extraDates: boolean;
}

interface Plan {
  rule: RecurrenceRule | null;
  lastDay: number;
  within: (local: CivilDateTime, instant: number) => boolean;
}

interface Context {
  window: ParseWindow;
  fromDay: number;
  toDay: number;
  notices: Notices;
  zones: Map<string, string | null>;
  steps: number;
  occurrences: CalendarOccurrence[];
  truncated: boolean;
}

class Notices {
  private readonly counts = new Map<string, number>();

  add(message: string): void {
    if (this.counts.size >= MAX_NOTICES && !this.counts.has(message)) return;
    this.counts.set(message, (this.counts.get(message) ?? 0) + 1);
  }

  list(): string[] {
    return [...this.counts].map(([message, count]) => (count > 1 ? `${message} (${count} times)` : message));
  }
}

/** Joins folded lines (RFC 5545 section 3.1) and drops empty ones. */
export function unfoldLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += raw.slice(1);
    } else if (raw !== "") {
      lines.push(raw);
    }
  }
  return lines;
}

export function parseContentLine(line: string): ContentLine | null {
  const length = line.length;
  let index = 0;
  while (index < length && line[index] !== ";" && line[index] !== ":") index += 1;
  if (index === 0 || index >= length) return null;
  const rawName = line.slice(0, index);
  const name = rawName.slice(rawName.lastIndexOf(".") + 1).toUpperCase();
  const parameters = new Map<string, string>();
  while (line[index] === ";") {
    const equals = line.indexOf("=", index);
    if (equals < 0) return null;
    const key = line.slice(index + 1, equals).toUpperCase();
    if (!/^[A-Z0-9-]+$/.test(key)) return null;
    index = equals + 1;
    let value = "";
    for (;;) {
      if (line[index] === '"') {
        const close = line.indexOf('"', index + 1);
        if (close < 0) return null;
        value += line.slice(index + 1, close);
        index = close + 1;
      } else {
        const begin = index;
        while (index < length && line[index] !== ";" && line[index] !== ":" && line[index] !== ",") index += 1;
        value += line.slice(begin, index);
      }
      if (line[index] !== ",") break;
      value += ",";
      index += 1;
    }
    parameters.set(key, value);
  }
  return line[index] === ":" ? { name, parameters, value: line.slice(index + 1) } : null;
}

function unescapeText(value: string): string {
  return value.replace(/\\([\s\S])/g, (_match, character: string) =>
    character === "n" || character === "N" ? "\n" : character,
  );
}

function escapeText(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Folds a content line at 75 octets without splitting a character. */
export function foldLine(line: string): string {
  let folded = "";
  let width = 0;
  for (const character of line) {
    const size = utf8Length(character);
    if (width + size > 75) {
      folded += "\r\n ";
      width = 1;
    }
    folded += character;
    width += size;
  }
  return folded;
}

/** One line of display text: no control or direction characters, bounded length. */
export function cleanText(value: string, limit: number): string {
  const text = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(text);
  return characters.length > limit ? `${characters.slice(0, limit - 3).join("")}...` : text;
}

/**
 * Reads an iCalendar feed and returns the occurrences that overlap the window.
 * Floating times and all-day dates use the window's time zone.
 */
export function parseCalendar(text: string, window: ParseWindow): ParsedCalendar {
  if (text.length > MAX_FEED_LENGTH) {
    throw new Error("The calendar feed is larger than 5 MiB. Use a calendar with fewer events.");
  }
  const lines = unfoldLines(text);
  if (!lines.some((line) => /^BEGIN:VCALENDAR\s*$/i.test(line))) {
    throw new Error(
      "The address did not return an iCalendar file. Use the iCalendar (.ics) address of the calendar and check that the calendar is shared by link.",
    );
  }
  const context: Context = {
    window,
    fromDay: daysFromCivil(zonedDateTime(window.from, window.timeZone)),
    toDay: daysFromCivil(zonedDateTime(window.to - 1, window.timeZone)) + 1,
    notices: new Notices(),
    zones: new Map(),
    steps: MAX_STEPS,
    occurrences: [],
    truncated: false,
  };
  const events = readEvents(lines, context);

  const masters = new Map<string, RawEvent>();
  for (const event of events) {
    if (event.start && !event.recurrenceId) masters.set(event.uid, event);
  }
  const overrides = new Map<string, RawEvent>();
  const overridden = new Map<string, Set<string>>();
  for (const event of events) {
    if (!event.start) {
      context.notices.add("An event without a readable start date was skipped.");
    } else if (event.recurrenceId) {
      const master = masters.get(event.uid);
      const key = timeKey(event.recurrenceId, master?.start?.time === null);
      overrides.set(`${event.uid}\n${key}`, event);
      overridden.set(event.uid, (overridden.get(event.uid) ?? new Set<string>()).add(key));
      if (event.thisAndFuture) {
        context.notices.add('A change to "this and following events" is applied to one occurrence only.');
      }
    }
  }
  for (const [uid, event] of masters) {
    if (!event.cancelled && event.start) expand(event, event.start, overridden.get(uid) ?? NO_KEYS, true, context);
  }
  for (const event of overrides.values()) {
    if (!event.cancelled && event.start && !masters.get(event.uid)?.cancelled) {
      expand(event, event.start, NO_KEYS, false, context);
    }
  }
  context.occurrences.sort((left, right) =>
    sortKey(left) - sortKey(right) || (left.title < right.title ? -1 : left.title > right.title ? 1 : 0),
  );
  return {
    occurrences: context.occurrences,
    events: events.length,
    notices: context.notices.list(),
    truncated: context.truncated,
  };
}

/** Writes all-day events for dated notes, stopping before `maxBytes`. */
export function writeCalendar(
  notes: readonly CalendarNote[],
  stamp: number,
  maxBytes: number,
): { text: string; written: number } {
  const day = civilFromDays(Math.floor(stamp / DAY_MS));
  const seconds = Math.floor((((stamp % DAY_MS) + DAY_MS) % DAY_MS) / 1_000);
  const created = `${compactDate(day)}T${two(Math.floor(seconds / 3_600))}${two(Math.floor(seconds / 60) % 60)}${two(seconds % 60)}Z`;
  const head = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Denote//Calendar and daily notes//EN", "CALSCALE:GREGORIAN"];
  const tail = "END:VCALENDAR\r\n";
  let text = head.map((line) => `${line}\r\n`).join("");
  let bytes = utf8Length(text) + utf8Length(tail);
  let written = 0;
  for (const note of notes) {
    const date = parseIsoDate(note.date);
    if (!date) continue;
    const block = [
      "BEGIN:VEVENT",
      `UID:${compactDate(date)}-${pathHash(note.path)}@denote.calendar`,
      `DTSTAMP:${created}`,
      `DTSTART;VALUE=DATE:${compactDate(date)}`,
      `DTEND;VALUE=DATE:${compactDate(addDays(date, 1))}`,
      `SUMMARY:${escapeText(cleanText(note.title, MAX_TITLE) || "Untitled note")}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    ].map((line) => `${foldLine(line)}\r\n`).join("");
    const size = utf8Length(block);
    if (bytes + size > maxBytes) break;
    text += block;
    bytes += size;
    written += 1;
  }
  return { text: text + tail, written };
}

function readEvents(lines: string[], context: Context): RawEvent[] {
  const events: RawEvent[] = [];
  let current: RawEvent | null = null;
  // Components open inside the current event, such as VALARM, whose properties are not the event's.
  let nested = 0;
  for (const line of lines) {
    const property = parseContentLine(line);
    if (!property) continue;
    const value = property.value.trim().toUpperCase();
    if (property.name === "BEGIN") {
      if (current) {
        nested += 1;
      } else if (value === "VEVENT") {
        if (events.length >= MAX_EVENTS) {
          context.truncated = true;
          context.notices.add(`The feed has more than ${MAX_EVENTS} events; the rest were ignored.`);
          return events;
        }
        current = {
          uid: `no-uid-${events.length}`, title: "", location: "", cancelled: false, start: null, end: null,
          duration: null, rules: [], excluded: [], recurrenceId: null, thisAndFuture: false, extraDates: false,
        };
        nested = 0;
      }
    } else if (property.name === "END") {
      if (current && value === "VEVENT") {
        current.title ||= "(No title)";
        events.push(current);
        current = null;
      } else if (nested > 0) {
        nested -= 1;
      }
    } else if (current && nested === 0) {
      readProperty(current, property, context);
    }
  }
  if (current) context.notices.add("The feed ends inside an event, so it may be incomplete.");
  return events;
}

function readProperty(event: RawEvent, { name, parameters, value }: ContentLine, context: Context): void {
  if (name === "UID") event.uid = cleanText(unescapeText(value), MAX_UID) || event.uid;
  else if (name === "SUMMARY") event.title = cleanText(unescapeText(value), MAX_TITLE);
  else if (name === "LOCATION") event.location = cleanText(unescapeText(value), MAX_LOCATION);
  else if (name === "STATUS") event.cancelled = value.trim().toUpperCase() === "CANCELLED";
  else if (name === "DTSTART") event.start = readTime(value, parameters, context);
  else if (name === "DTEND") event.end = readTime(value, parameters, context);
  else if (name === "DURATION") event.duration = parseDuration(value);
  else if (name === "RRULE") event.rules.push(value);
  else if (name === "RDATE") event.extraDates = true;
  else if (name === "RECURRENCE-ID") {
    event.recurrenceId = readTime(value, parameters, context);
    event.thisAndFuture = parameters.get("RANGE")?.toUpperCase() === "THISANDFUTURE";
  } else if (name === "EXDATE") {
    for (const part of value.split(",")) {
      const time = readTime(part, parameters, context);
      if (time && event.excluded.length < MAX_OCCURRENCES_PER_EVENT) event.excluded.push(time);
    }
  }
}

function readTime(value: string, parameters: Map<string, string>, context: Context): EventTime | null {
  const parsed = parseTimeValue(value);
  if (!parsed) return null;
  return { date: parsed.date, time: parsed.time, zone: parsed.utc ? "UTC" : zoneOf(parameters.get("TZID"), context) };
}

function parseTimeValue(value: string): TimeValue | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim());
  if (!match) return null;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (!isCivilDate(date)) return null;
  if (match[4] === undefined) return { date, time: null, utc: false };
  const time = { hour: Number(match[4]), minute: Number(match[5]), second: Math.min(Number(match[6] ?? 0), 59) };
  if (time.hour > 23 || time.minute > 59) return null;
  return { date, time, utc: match[7] !== undefined };
}

function parseDuration(value: string): Duration | null {
  const match = /^([+-])?P(?:(\d{1,5})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,5})M)?(?:(\d{1,6})S)?)?$/i
    .exec(value.trim());
  if (!match || match[1] === "-") return null;
  const number = (index: number) => Number(match[index] ?? 0);
  return {
    days: number(2) * 7 + number(3),
    ms: number(4) * 3_600_000 + number(5) * 60_000 + number(6) * 1_000,
  };
}

function zoneOf(tzid: string | undefined, context: Context): string {
  if (tzid === undefined || tzid.trim() === "") return context.window.timeZone;
  let zone = context.zones.get(tzid);
  if (zone === undefined) {
    zone = findZone(tzid.trim());
    if (context.zones.size < 256) context.zones.set(tzid, zone);
  }
  if (zone === null) {
    context.notices.add(
      `Unknown time zone "${cleanText(tzid, 40)}": its times are read in ${context.window.timeZone}.`,
    );
    return context.window.timeZone;
  }
  return zone;
}

function findZone(tzid: string): string | null {
  const segments = tzid.split("/").filter((segment) => segment !== "");
  const candidates = [
    tzid,
    WINDOWS_ZONES.get(tzid.toLowerCase()),
    segments.slice(-3).join("/"),
    segments.slice(-2).join("/"),
  ];
  return candidates.find((candidate) => candidate !== undefined && isTimeZone(candidate)) ?? null;
}

function instantOf(time: EventTime): number {
  return resolveLocal(time.time ? { ...time.date, ...time.time } : midnight(time.date), time.zone);
}

/** Identifies an occurrence: by date for all-day series, by instant otherwise. */
function timeKey(time: EventTime, allDay: boolean): string {
  return allDay || !time.time ? `D${daysFromCivil(time.date)}` : `T${instantOf(time)}`;
}

function recurrencePlan(event: RawEvent, start: EventTime, context: Context): Plan {
  const once: Plan = { rule: null, lastDay: Number.POSITIVE_INFINITY, within: () => true };
  if (event.extraDates) context.notices.add("Extra repeat dates (RDATE) are not supported and are not shown.");
  if (event.rules.length === 0) return once;
  const result: ReturnType<typeof parseRule> = event.rules.length > 1
    ? { unsupported: "several RRULE lines" }
    : parseRule(event.rules[0] ?? "");
  if ("unsupported" in result) {
    context.notices.add(`Unsupported repeat rule (${result.unsupported}): the event is shown once.`);
    return once;
  }
  const { rule } = result;
  if (rule.until === null) return { ...once, rule };
  const until = parseTimeValue(rule.until);
  if (!until) {
    context.notices.add("Unsupported repeat rule (UNTIL): the event is shown once.");
    return once;
  }
  const untilDay = daysFromCivil(until.date);
  if (!start.time || !until.time) {
    return { rule, lastDay: untilDay, within: (local) => daysFromCivil(local) <= untilDay };
  }
  const limit = localMs({ ...until.date, ...until.time });
  return until.utc
    ? { rule, lastDay: untilDay + 1, within: (_local, instant) => instant <= limit }
    : { rule, lastDay: untilDay, within: (local) => localMs(local) <= limit };
}

function* occurrenceDates(
  rule: RecurrenceRule | null,
  start: CivilDate,
  skipBefore: number,
  through: number,
  context: Context,
): Generator<CivilDate> {
  if (!rule) {
    yield start;
    return;
  }
  const budget = { steps: Math.min(MAX_EVENT_STEPS, context.steps) };
  const granted = budget.steps;
  try {
    yield* recurrenceDates(rule, start, skipBefore, through, budget);
  } finally {
    context.steps -= granted - budget.steps;
    if (budget.steps <= 0) {
      context.notices.add("A repeating event has too many repeats to expand; later ones were left out.");
    }
  }
}

function expand(
  event: RawEvent,
  start: EventTime,
  overridden: ReadonlySet<string>,
  recurring: boolean,
  context: Context,
): void {
  const clock = start.time;
  const plan: Plan = recurring
    ? recurrencePlan(event, start, context)
    : { rule: null, lastDay: Number.POSITIVE_INFINITY, within: () => true };
  const excluded = new Set(event.excluded.map((time) => timeKey(time, clock === null)));
  const first = daysFromCivil(start.date);
  let emitted = 0;
  const emit = (occurrence: Pick<CalendarOccurrence, "allDay" | "start" | "end">): boolean => {
    if (context.occurrences.length >= MAX_OCCURRENCES) {
      context.truncated = true;
      context.notices.add(`More than ${MAX_OCCURRENCES} occurrences are in range; the rest were left out.`);
      return false;
    }
    if (emitted >= MAX_OCCURRENCES_PER_EVENT) {
      context.truncated = true;
      context.notices.add(`An event repeats more than ${MAX_OCCURRENCES_PER_EVENT} times in range; the rest were left out.`);
      return false;
    }
    emitted += 1;
    context.occurrences.push({ uid: event.uid, title: event.title, location: event.location, ...occurrence });
    return true;
  };

  if (!clock) {
    const length = event.end ? Math.max(1, daysFromCivil(event.end.date) - first)
      : event.duration ? Math.max(1, event.duration.days + Math.ceil(event.duration.ms / DAY_MS))
      : 1;
    const through = Math.min(context.toDay, plan.lastDay);
    for (const date of occurrenceDates(plan.rule, start.date, context.fromDay - length, through, context)) {
      const day = daysFromCivil(date);
      if (day !== first && !plan.within(midnight(date), 0)) break;
      if (day + length <= context.fromDay || day >= context.toDay) continue;
      if (excluded.has(`D${day}`) || overridden.has(`D${day}`)) continue;
      if (!emit({ allDay: true, start: day, end: day + length })) break;
    }
    return;
  }

  const { from, to } = context.window;
  const origin = resolveLocal({ ...start.date, ...clock }, start.zone);
  const exact = event.end ? Math.max(0, instantOf(event.end) - origin) : null;
  const nominal = exact === null ? event.duration : null;
  const endOf = (local: CivilDateTime, instant: number): number => {
    if (exact !== null) return instant + exact;
    if (!nominal) return instant;
    return Math.max(instant, resolveLocal({ ...addDays(local, nominal.days), ...clock }, start.zone) + nominal.ms);
  };
  const span = Math.ceil(((exact ?? 0) + (nominal ? nominal.days * DAY_MS + nominal.ms : 0)) / DAY_MS) + 2;
  const fromDay = Math.floor(from / DAY_MS) - span;
  const through = Math.min(Math.floor(to / DAY_MS) + 2, plan.lastDay);
  for (const date of occurrenceDates(plan.rule, start.date, fromDay, through, context)) {
    const day = daysFromCivil(date);
    if (day < fromDay) continue;
    const local = { ...date, ...clock };
    const instant = day === first ? origin : resolveLocal(local, start.zone);
    if (day !== first && !plan.within(local, instant)) break;
    const end = endOf(local, instant);
    if (instant >= to || (end <= from && instant < from)) continue;
    const keys = [`T${instant}`, `D${day}`];
    if (keys.some((key) => excluded.has(key) || overridden.has(key))) continue;
    if (!emit({ allDay: false, start: instant, end })) break;
  }
}

function sortKey(occurrence: CalendarOccurrence): number {
  return occurrence.allDay ? occurrence.start * DAY_MS : occurrence.start;
}

function compactDate({ year, month, day }: CivilDate): string {
  return `${String(year).padStart(4, "0")}${two(month)}${two(day)}`;
}

/** Two FNV-1a passes over the path give a stable 64-bit identifier. */
function pathHash(path: string): string {
  let low = 0x811c9dc5;
  let high = 0x9e3779b9;
  for (let index = 0; index < path.length; index += 1) {
    const unit = path.charCodeAt(index);
    low = Math.imul(low ^ unit, 0x01000193);
    high = Math.imul(high ^ unit ^ (index & 0xff), 0x01000193);
  }
  return [high, low].map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
}
