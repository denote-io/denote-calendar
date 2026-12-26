import {
  addDays,
  DAY_MS,
  daysFromCivil,
  isoDate,
  midnight,
  resolveLocal,
  two,
  weekdayOf,
  zonedDateTime,
  type CivilDate,
} from "./civilTime";
import type { ExternalEvents } from "./externalStore";
import type { CalendarOccurrence } from "./icalendar";

const AGENDA_DAYS = 14;
const MAX_DAY_ENTRIES = 40;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const REFRESH = '"Calendar: refresh external events"';

export interface DayEntry {
  allDay: boolean;
  time: string;
  title: string;
  location: string;
}

export interface SidebarState {
  now: number;
  timeZone: string;
  feedSet: boolean;
  commands: boolean;
  events: ExternalEvents | null;
  status: string;
}

/** The part of each occurrence that falls on one local day, all-day entries first. */
export function dayEntries(occurrences: readonly CalendarOccurrence[], date: CivilDate, timeZone: string): DayEntry[] {
  const day = daysFromCivil(date);
  const from = resolveLocal(midnight(date), timeZone);
  const to = resolveLocal(midnight(addDays(date, 1)), timeZone);
  const entries: (DayEntry & { order: number })[] = [];
  for (const { allDay, start, end, title, location } of occurrences) {
    if (allDay) {
      if (start <= day && day < end) entries.push({ allDay, time: "", title, location, order: Number.NEGATIVE_INFINITY });
    } else if (start < to && (end > from || start >= from)) {
      const begin = start < from ? "00:00" : clockLabel(start, timeZone);
      const time = end === start ? begin : `${begin}-${end >= to ? "24:00" : clockLabel(end, timeZone)}`;
      entries.push({ allDay, time, title, location, order: start });
    }
  }
  entries.sort((left, right) =>
    (left.order === right.order ? 0 : left.order < right.order ? -1 : 1) ||
    (left.title < right.title ? -1 : left.title > right.title ? 1 : 0),
  );
  return entries.map(({ allDay, time, title, location }) => ({ allDay, time, title, location }));
}

export function dayLabel(date: CivilDate): string {
  return `${WEEKDAYS[weekdayOf(daysFromCivil(date))]} ${date.day} ${MONTHS[date.month - 1]} ${date.year}`;
}

/** The plain text of the External events view. */
export function sidebarText({ now, timeZone, feedSet, commands, events, status }: SidebarState): string {
  const lines: string[] = [];
  if (status) lines.push(status, "");
  if (!commands) {
    lines.push(
      "The Commands permission is not approved, so external events cannot be refreshed. Approve the permissions of this plugin again under Settings -> Plugins.",
      "",
    );
  }
  if (!events) {
    lines.push(
      ...(feedSet
        ? ["No external events are stored.", `Run ${REFRESH} from the command palette.`]
        : [
            "No calendar feed is set.",
            `Paste the secret iCalendar address of your calendar into "Calendar feed address" in the plugin settings, then run ${REFRESH} from the command palette.`,
          ]),
    );
    return lines.join("\n");
  }

  const today = zonedDateTime(now, timeZone);
  const fetched = zonedDateTime(events.fetchedAt, timeZone);
  lines.push(`Last refresh: ${dayLabel(fetched)}, ${two(fetched.hour)}:${two(fetched.minute)} (${timeZone})`);
  if (now - events.fetchedAt > DAY_MS) {
    lines.push(`These events are more than a day old. Run ${REFRESH} to update them.`);
  }
  if (!feedSet) lines.push("No calendar feed is set, so these events cannot be refreshed.");
  if (events.truncated) lines.push("Some events are missing from this list. The notices below say why.");
  lines.push("", `Next ${AGENDA_DAYS} days`);
  let shown = 0;
  for (let offset = 0; offset < AGENDA_DAYS; offset += 1) {
    const date = addDays(today, offset);
    const entries = dayEntries(events.occurrences, date, timeZone);
    if (entries.length === 0) continue;
    shown += entries.length;
    lines.push("", `${dayLabel(date)}${offset === 0 ? " (today)" : offset === 1 ? " (tomorrow)" : ""}`);
    for (const { allDay, time, title, location } of entries.slice(0, MAX_DAY_ENTRIES)) {
      lines.push(`  ${allDay ? "All day" : time}  ${title}${location ? ` (${location})` : ""}`);
    }
    if (entries.length > MAX_DAY_ENTRIES) lines.push(`  ... and ${entries.length - MAX_DAY_ENTRIES} more`);
  }
  if (shown === 0) lines.push("", `No external events in the next ${AGENDA_DAYS} days.`);
  if (events.notices.length > 0) {
    lines.push("", "Notices", ...events.notices.map((notice) => `- ${notice}`));
  }
  lines.push(
    "",
    `Stored: ${isoDate(zonedDateTime(events.from, timeZone))} to ${isoDate(zonedDateTime(events.to - 1, timeZone))}.`,
  );
  return lines.join("\n");
}

function clockLabel(instant: number, timeZone: string): string {
  const { hour, minute } = zonedDateTime(instant, timeZone);
  return `${two(hour)}:${two(minute)}`;
}
