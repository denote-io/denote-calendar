import type {
  PluginActivationContext,
  PluginCalendarModel,
  PluginDisposable,
  PluginManifest,
  PluginUserActionContext,
} from "@denote/plugin-sdk";
import { dayEntries, sidebarText } from "./agenda";
import { frontmatterDate } from "./calendar";
import {
  addDays,
  isoDate,
  midnight,
  parseIsoDate,
  resolveLocal,
  systemTimeZone,
  zonedDateTime,
} from "./civilTime";
import { CurrentNote, isMarkdownPath } from "./currentNote";
import { decodeEvents, encodeEvents, EXTERNAL_EVENTS_KEY, type ExternalEvents } from "./externalStore";
import { checkFeedAddress, errorText, feedHosts, fetchFeed } from "./feed";
import { parseCalendar, writeCalendar, type CalendarNote } from "./icalendar";
import { noteLines, upsertBlock } from "./noteBlock";

const DAYS_BACK = 30;
const DAYS_AHEAD = 180;
export const EXTERNAL_VIEW_ID = "denote.calendar.external-events";
export const COMMANDS = {
  refresh: "denote.calendar.refresh-external-events",
  addToNote: "denote.calendar.add-external-events-to-note",
  clear: "denote.calendar.clear-external-events",
  copyNotes: "denote.calendar.copy-notes-as-icalendar",
} as const;
/** Denote accepts at most 1 MiB of clipboard text. */
const CLIPBOARD_BYTES_LIMIT = 1024 * 1024 - 1024;
const HOUR_MS = 3_600_000;

export interface Clock {
  now: () => number;
  timeZone: () => string;
}

const systemClock: Clock = { now: () => Date.now(), timeZone: systemTimeZone };

export interface ExternalCalendar {
  /** Keeps the dated notes of the most recent dated-view query for the iCalendar export. */
  rememberNotes: (model: PluginCalendarModel) => void;
}

/** The stored range: whole local days around today. */
export function syncWindow(now: number, timeZone: string): { from: number; to: number } {
  const today = zonedDateTime(now, timeZone);
  return {
    from: resolveLocal(midnight(addDays(today, -DAYS_BACK)), timeZone),
    to: resolveLocal(midnight(addDays(today, DAYS_AHEAD + 1)), timeZone),
  };
}

/**
 * Registers the external calendar commands and view for the capabilities that
 * are approved. Nothing is fetched or written until a command runs.
 */
export async function activateExternalCalendar(
  context: PluginActivationContext,
  manifest: PluginManifest,
  feedSetting: unknown,
  clock: Clock = systemClock,
): Promise<ExternalCalendar> {
  const { commands, sidebar, noteEvents } = context.capabilities;
  const hosts = feedHosts(manifest);
  const feedUrl = typeof feedSetting === "string" ? feedSetting.trim() : "";
  const current = new CurrentNote();
  let events: ExternalEvents | null = null;
  let notes: CalendarNote[] | null = null;
  let status = "";
  let view: PluginDisposable | null = null;
  let viewText: string | null = null;
  let renderedHour = 0;

  const render = () => {
    if (!sidebar) return;
    const now = clock.now();
    renderedHour = Math.floor(now / HOUR_MS);
    const text = sidebarText({
      now, timeZone: clock.timeZone(), feedSet: feedUrl !== "", commands: !!commands, events, status,
    });
    if (text === viewText) return;
    viewText = text;
    // The host replaces a view registered again under the same ID, so only the newest handle needs disposing.
    view = sidebar.register({ id: EXTERNAL_VIEW_ID, title: "External events", content: text });
  };

  const command = (id: string, title: string, run: (action: PluginUserActionContext) => Promise<string>) => {
    if (!commands) return;
    context.subscriptions.add(commands.register({
      id,
      title,
      run: async (action) => {
        try {
          status = await run(action);
        } catch (error) {
          const message = errorText(error);
          status = `${title} failed. ${message}`;
          context.logger.error(`${title} failed.`, { error: message });
          render();
          throw new Error(message);
        }
        render();
      },
    }));
  };

  if (!commands && !sidebar) {
    context.logger.info("External calendars are off: the Commands and Sidebar permissions are not approved.");
    return { rememberNotes: () => undefined };
  }

  try {
    const stored = await context.storage.get<unknown>(EXTERNAL_EVENTS_KEY);
    events = stored === null || stored === undefined ? null : decodeEvents(stored);
    if (stored !== null && stored !== undefined && !events) {
      status = 'The stored external events could not be read. Run "Calendar: refresh external events" again.';
      context.logger.warn("Stored external events have an unknown shape and were ignored.");
    }
  } catch (error) {
    status = `The stored external events could not be loaded. ${errorText(error)}`;
    context.logger.error("Could not load the stored external events.", { error: errorText(error) });
  }

  command(COMMANDS.refresh, "Calendar: refresh external events", async ({ capabilities }) => {
    const address = checkFeedAddress(feedUrl, hosts);
    if (!address.ok) throw new Error(address.message);
    if (!capabilities.network) throw new Error(missingPermission("Network"));
    const body = await fetchFeed(capabilities.network, address.url, hosts);
    const now = clock.now();
    const timeZone = clock.timeZone();
    const range = syncWindow(now, timeZone);
    const parsed = parseCalendar(body, { ...range, timeZone });
    const { value, stored } = encodeEvents({
      fetchedAt: now, ...range, truncated: parsed.truncated, notices: parsed.notices, occurrences: parsed.occurrences,
    });
    await context.storage.set(EXTERNAL_EVENTS_KEY, value);
    events = decodeEvents(value);
    return `Refreshed from ${address.host}: ${count(stored, "occurrence")} from ${count(parsed.events, "event")} in the feed.`;
  });

  command(COMMANDS.addToNote, "Calendar: add today's external events to the current note", async ({ capabilities }) => {
    const workspace = capabilities.workspaceWrite;
    if (!workspace) throw new Error(missingPermission("Workspace write"));
    if (!noteEvents) throw new Error(missingPermission("Note events"));
    if (!events) throw new Error('No external events are stored. Run "Calendar: refresh external events" first.');
    const path = current.latest(isMarkdownPath);
    if (!path) throw new Error("No current note. Open or edit a Markdown note, then run this command again.");
    const { content, version } = await workspace.readText(path);
    const timeZone = clock.timeZone();
    const date = frontmatterDate(content) ?? isoDate(zonedDateTime(clock.now(), timeZone));
    const day = parseIsoDate(date);
    if (!day) throw new Error(`The date ${date} of ${path} cannot be used. Use a date: YYYY-MM-DD in its frontmatter.`);
    const from = resolveLocal(midnight(day), timeZone);
    const to = resolveLocal(midnight(addDays(day, 1)), timeZone);
    if (from < events.from || to > events.to) {
      throw new Error(
        `The stored external events cover ${isoDate(zonedDateTime(events.from, timeZone))} to ${isoDate(zonedDateTime(events.to - 1, timeZone))}, not ${date}. Change the date of the note, or refresh the events when the date is near today.`,
      );
    }
    const entries = dayEntries(events.occurrences, day, timeZone);
    const next = upsertBlock(content, noteLines(entries, date));
    if (next !== content) await workspace.writeText(path, next, version);
    return `Added ${count(entries.length, "external event")} of ${date} to ${path}.`;
  });

  command(COMMANDS.clear, "Calendar: clear external events", async () => {
    await context.storage.delete(EXTERNAL_EVENTS_KEY);
    events = null;
    return "Cleared the stored external events.";
  });

  command(COMMANDS.copyNotes, "Calendar: copy dated notes as iCalendar", async ({ capabilities }) => {
    if (!notes) throw new Error("Open Calendar once, then run this command again.");
    if (!capabilities.clipboardWrite) throw new Error(missingPermission("Clipboard write"));
    if (notes.length === 0) throw new Error("The dates shown last in Calendar have no daily or dated notes to copy.");
    const { text, written } = writeCalendar(notes, clock.now(), CLIPBOARD_BYTES_LIMIT);
    await capabilities.clipboardWrite.writeText(text);
    return written < notes.length
      ? `Copied ${written} of ${count(notes.length, "dated note")} as iCalendar. The rest did not fit into the clipboard.`
      : `Copied ${count(written, "dated note")} as iCalendar.`;
  });

  if (noteEvents) {
    context.subscriptions.add(noteEvents.subscribe((event) => {
      try {
        current.handle(event);
        // The agenda starts today, so it is drawn again once the hour has changed.
        if (Math.floor(clock.now() / HOUR_MS) !== renderedHour) render();
      } catch (error) {
        context.logger.warn("Could not follow a note event.", { error: errorText(error) });
      }
    }));
  }
  context.subscriptions.add({ dispose: () => view?.dispose() });
  render();

  return {
    rememberNotes: (model) => {
      if ((model.view ?? "dated") !== "dated") return;
      notes = model.days.flatMap((day) =>
        day.notes.map((note) => ({ date: day.date, title: note.title, path: note.path })),
      );
    },
  };
}

function missingPermission(name: string): string {
  return `This command needs the ${name} permission. Approve the permissions of Calendar and daily notes again under Settings -> Plugins.`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}
