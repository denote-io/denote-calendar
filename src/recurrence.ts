import {
  civilFromDays,
  daysFromCivil,
  daysInMonth,
  weekdayOf,
  type CivilDate,
} from "./civilTime";

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface WeekdayRule {
  weekday: number;
  ordinal: number;
}

export interface RecurrenceRule {
  frequency: Frequency;
  interval: number;
  count: number | null;
  until: string | null;
  byDay: WeekdayRule[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPosition: number[];
  weekStart: number;
}

export type RuleResult = { rule: RecurrenceRule } | { unsupported: string };

export interface StepBudget {
  steps: number;
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const FREQUENCIES: readonly string[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const MAX_LIST = 64;

/** Reads an RRULE value, or names the first part this plugin cannot expand. */
export function parseRule(value: string): RuleResult {
  const parts = new Map<string, string>();
  for (const part of value.split(";")) {
    if (!part) continue;
    const split = part.indexOf("=");
    const name = (split < 0 ? part : part.slice(0, split)).trim().toUpperCase();
    if (split < 0 || parts.has(name)) return { unsupported: partName(name) };
    parts.set(name, part.slice(split + 1).trim().toUpperCase());
  }
  const frequency = parts.get("FREQ") ?? "";
  if (!FREQUENCIES.includes(frequency)) {
    return { unsupported: /^[A-Z]{1,12}$/.test(frequency) ? `FREQ=${frequency}` : "FREQ" };
  }
  const rule: RecurrenceRule = {
    frequency: frequency as Frequency,
    interval: 1,
    count: null,
    until: null,
    byDay: [],
    byMonthDay: [],
    byMonth: [],
    bySetPosition: [],
    weekStart: 1,
  };
  for (const [name, text] of parts) {
    let valid = true;
    if (name === "FREQ") continue;
    else if (name === "INTERVAL") valid = setNumber(text, 1, 10_000, (number) => { rule.interval = number; });
    else if (name === "COUNT") valid = setNumber(text, 1, 1_000_000, (number) => { rule.count = number; });
    else if (name === "UNTIL") rule.until = text;
    else if (name === "WKST") valid = setWeekday(text, (weekday) => { rule.weekStart = weekday; });
    else if (name === "BYDAY") valid = setWeekdays(text, rule.byDay);
    else if (name === "BYMONTHDAY") valid = setNumbers(text, 31, true, rule.byMonthDay);
    else if (name === "BYMONTH") valid = setNumbers(text, 12, false, rule.byMonth);
    else if (name === "BYSETPOS") valid = setNumbers(text, 366, true, rule.bySetPosition);
    else return { unsupported: partName(name) };
    if (!valid) return { unsupported: partName(name) };
  }
  const { byDay, byMonth, byMonthDay, bySetPosition } = rule;
  const ordinals = byDay.some(({ ordinal }) => ordinal !== 0);
  const periodic = frequency === "MONTHLY" || frequency === "YEARLY";
  if (ordinals && (!periodic || byMonthDay.length > 0)) return { unsupported: "BYDAY" };
  if (frequency === "WEEKLY" && byMonthDay.length > 0) return { unsupported: "BYMONTHDAY" };
  if (frequency === "YEARLY" && byDay.length > 0 && byMonth.length === 0) return { unsupported: "BYDAY" };
  if (bySetPosition.length > 0 && !periodic) return { unsupported: "BYSETPOS" };
  return { rule };
}

/**
 * Local dates of a recurrence in ascending order. The start date is always the
 * first occurrence. Periods before `skipBefore` are skipped when the rule has
 * no COUNT, and no later date after `through` is produced.
 */
export function* recurrenceDates(
  rule: RecurrenceRule,
  start: CivilDate,
  skipBefore: number,
  through: number,
  budget: StepBudget,
): Generator<CivilDate> {
  const first = daysFromCivil(start);
  let remaining = rule.count ?? Number.POSITIVE_INFINITY;
  yield start;
  remaining -= 1;
  if (first > through) return;
  let period = rule.count === null ? firstPeriod(rule, start, first, skipBefore) : 0;
  while (remaining > 0) {
    if (budget.steps <= 0) return;
    budget.steps -= 1;
    const { begin, days } = periodDays(rule, start, first, period);
    if (begin > through) return;
    for (const day of days) {
      if (day <= first) continue;
      if (day > through || remaining <= 0) return;
      yield civilFromDays(day);
      remaining -= 1;
    }
    period += 1;
  }
}

function firstPeriod(rule: RecurrenceRule, start: CivilDate, first: number, skipBefore: number): number {
  if (skipBefore <= first) return 0;
  const target = civilFromDays(skipBefore);
  const span = rule.frequency === "DAILY" ? (skipBefore - first) / rule.interval
    : rule.frequency === "WEEKLY" ? (skipBefore - first) / (7 * rule.interval)
    : rule.frequency === "MONTHLY"
      ? ((target.year - start.year) * 12 + target.month - start.month) / rule.interval
      : (target.year - start.year) / rule.interval;
  return Math.max(0, Math.floor(span) - 1);
}

function periodDays(
  rule: RecurrenceRule,
  start: CivilDate,
  first: number,
  period: number,
): { begin: number; days: number[] } {
  const step = period * rule.interval;
  let begin: number;
  let days: number[];
  if (rule.frequency === "DAILY") {
    begin = first + step;
    days = [begin].filter((day) => matchesWeekday(rule, day) && matchesMonthDay(rule, day));
  } else if (rule.frequency === "WEEKLY") {
    begin = first - ((weekdayOf(first) - rule.weekStart + 7) % 7) + step * 7;
    const weekdays = rule.byDay.length > 0 ? rule.byDay.map(({ weekday }) => weekday) : [weekdayOf(first)];
    days = Array.from({ length: 7 }, (_, offset) => begin + offset)
      .filter((day) => weekdays.includes(weekdayOf(day)));
  } else if (rule.frequency === "MONTHLY") {
    const index = start.year * 12 + start.month - 1 + step;
    const year = Math.floor(index / 12);
    const month = index - year * 12 + 1;
    begin = daysFromCivil({ year, month, day: 1 });
    days = monthDays(rule, start, year, month);
  } else {
    const year = start.year + step;
    begin = daysFromCivil({ year, month: 1, day: 1 });
    const months = rule.byMonth.length > 0 ? rule.byMonth
      : rule.byMonthDay.length > 0 ? Array.from({ length: 12 }, (_, index) => index + 1)
      : [start.month];
    days = months.flatMap((month) => monthDays(rule, start, year, month));
  }
  days = [...new Set(days)]
    .filter((day) => rule.byMonth.length === 0 || rule.byMonth.includes(civilFromDays(day).month))
    .sort((left, right) => left - right);
  if (rule.bySetPosition.length > 0) {
    const picked = rule.bySetPosition
      .map((position) => days[position > 0 ? position - 1 : days.length + position])
      .filter((day): day is number => day !== undefined);
    days = [...new Set(picked)].sort((left, right) => left - right);
  }
  return { begin, days };
}

function monthDays(rule: RecurrenceRule, start: CivilDate, year: number, month: number): number[] {
  const length = daysInMonth(year, month);
  const base = daysFromCivil({ year, month, day: 1 });
  if (rule.byMonthDay.length > 0) {
    return rule.byMonthDay
      .map((day) => (day > 0 ? day : length + 1 + day))
      .filter((day) => day >= 1 && day <= length)
      .map((day) => base + day - 1)
      .filter((day) => matchesWeekday(rule, day));
  }
  if (rule.byDay.length > 0) {
    return rule.byDay.flatMap(({ weekday, ordinal }) => {
      const matches = Array.from({ length }, (_, offset) => base + offset)
        .filter((day) => weekdayOf(day) === weekday);
      if (ordinal === 0) return matches;
      const match = matches[ordinal > 0 ? ordinal - 1 : matches.length + ordinal];
      return match === undefined ? [] : [match];
    });
  }
  return start.day <= length ? [base + start.day - 1] : [];
}

function matchesWeekday(rule: RecurrenceRule, day: number): boolean {
  return rule.byDay.length === 0 || rule.byDay.some(({ weekday }) => weekday === weekdayOf(day));
}

function matchesMonthDay(rule: RecurrenceRule, day: number): boolean {
  if (rule.byMonthDay.length === 0) return true;
  const date = civilFromDays(day);
  const length = daysInMonth(date.year, date.month);
  return rule.byMonthDay.some((value) => (value > 0 ? value : length + 1 + value) === date.day);
}

function setNumber(text: string, minimum: number, maximum: number, set: (value: number) => void): boolean {
  if (!/^\d{1,9}$/.test(text)) return false;
  const number = Number(text);
  if (number < minimum || number > maximum) return false;
  set(number);
  return true;
}

function setNumbers(text: string, maximum: number, signed: boolean, target: number[]): boolean {
  const values = text.split(",");
  if (values.length > MAX_LIST) return false;
  for (const value of values) {
    if (!(signed ? /^[+-]?\d{1,3}$/ : /^\d{1,3}$/).test(value)) return false;
    const number = Number(value);
    if (number === 0 || Math.abs(number) > maximum) return false;
    target.push(number);
  }
  return true;
}

function setWeekday(text: string, set: (weekday: number) => void): boolean {
  const weekday = WEEKDAYS.indexOf(text);
  if (weekday < 0) return false;
  set(weekday);
  return true;
}

function setWeekdays(text: string, target: WeekdayRule[]): boolean {
  const values = text.split(",");
  if (values.length > MAX_LIST) return false;
  for (const value of values) {
    const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(value);
    if (!match) return false;
    const ordinal = match[1] === undefined ? 0 : Number(match[1]);
    if (match[1] !== undefined && (ordinal === 0 || Math.abs(ordinal) > 53)) return false;
    target.push({ weekday: WEEKDAYS.indexOf(match[2] ?? ""), ordinal });
  }
  return true;
}

function partName(name: string): string {
  return /^[A-Z][A-Z-]{0,19}$/.test(name) ? name : "an unreadable part";
}
