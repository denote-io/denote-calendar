import { describe, expect, it } from "vitest";
import type { PluginNetworkResponse } from "@denote/plugin-sdk";
import plugin from "../src/index";
import { EXTERNAL_EVENTS_KEY } from "../src/externalStore";
import { activateExternalCalendar, COMMANDS, EXTERNAL_VIEW_ID, syncWindow, type Clock } from "../src/externalSync";
import { BLOCK_END, BLOCK_START } from "../src/noteBlock";
import { createFakeHost, type FakeHostOptions } from "./fakeHost";

const NOW = Date.UTC(2021, 2, 10, 8, 0);
const CLOCK: Clock = { now: () => NOW, timeZone: () => "Europe/Rome" };
const SETTING = "webcal://calendar.google.com/calendar/ical/synthetic-token/basic.ics";
const ADDRESS = "https://calendar.google.com/calendar/ical/synthetic-token/basic.ics";
const FEED = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:standup@example.test",
  "DTSTART;TZID=Europe/Rome:20210310T093000",
  "DTEND;TZID=Europe/Rome:20210310T100000",
  "SUMMARY:Team standup",
  "LOCATION:Room 4",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:offsite@example.test",
  "DTSTART;VALUE=DATE:20210310",
  "SUMMARY:Offsite",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:review@example.test",
  "DTSTART:20210312T140000Z",
  "DTEND:20210312T150000Z",
  `SUMMARY:Review ${BLOCK_END} #tag`,
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:old@example.test",
  "DTSTART:20200101T100000Z",
  "SUMMARY:Long ago",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");
const AGENDA = [
  "Last refresh: Wed 10 Mar 2021, 09:00 (Europe/Rome)",
  "",
  "Next 14 days",
  "",
  "Wed 10 Mar 2021 (today)",
  "  All day  Offsite",
  "  09:30-10:00  Team standup (Room 4)",
  "",
  "Fri 12 Mar 2021",
  `  15:00-16:00  Review ${BLOCK_END} #tag`,
  "",
  "Stored: 2021-02-08 to 2021-09-06.",
].join("\n");
const TODAY_BLOCK = `${BLOCK_START}\n- All day: Offsite\n- 09:30-10:00 Team standup (Room 4)\n${BLOCK_END}\n`;

const answer = (body: string, status = 200): (() => PluginNetworkResponse) => () => ({ status, headers: {}, body });

async function start(options: FakeHostOptions = {}, clock: Clock = CLOCK) {
  const host = createFakeHost(options);
  const external = await activateExternalCalendar(host.context, plugin.manifest, options.settings?.feedUrl, clock);
  return { host, external, view: () => host.view(EXTERNAL_VIEW_ID) };
}

async function failure(run: Promise<void>): Promise<string> {
  const error = await run.then(() => null, (caught: unknown) => caught);
  if (!(error instanceof Error)) throw new Error("Expected the command to fail");
  return error.message;
}

describe("external calendar activation", () => {
  it("declares the permissions and keeps the feed address sensitive", () => {
    expect(plugin.manifest.version).toBe("0.3.1");
    expect(plugin.manifest.permissions).toEqual([
      { capability: "calendar" },
      { capability: "commands" },
      { capability: "sidebar" },
      { capability: "note-events" },
      {
        capability: "network",
        hosts: [
          "calendar.google.com", "*.icloud.com", "outlook.office365.com", "outlook.live.com",
          "*.fastmail.com", "*.proton.me", "*.nextcloud.com", "*.ts.net",
        ],
      },
      { capability: "workspace-write" },
      { capability: "clipboard-write" },
    ]);
    expect(plugin.manifest.settings?.properties.feedUrl).toMatchObject({ type: "string", default: "", sensitive: true });
  });

  it("registers the commands and the view without a request, a stored value, or a note change", async () => {
    const files = { "Notes/Today.md": "# Today\n" };
    const { host, view } = await start({ files });
    expect([...host.commands.keys()]).toEqual(Object.values(COMMANDS));
    expect([...host.commands.values()].map(({ title }) => title)).toEqual([
      "Calendar: refresh external events",
      "Calendar: add today's external events to the current note",
      "Calendar: clear external events",
      "Calendar: copy dated notes as iCalendar",
    ]);
    expect(host.sidebar.get(EXTERNAL_VIEW_ID)?.title).toBe("External events");
    expect(view()).toMatch(/^No calendar feed is set\./);
    await host.emit({ path: "Notes/Today.md", kind: "opened" });
    expect(host.requests).toEqual([]);
    expect(host.storage.size).toBe(0);
    expect(Object.fromEntries(host.files)).toEqual(files);

    const withFeed = await start({ settings: { feedUrl: SETTING } });
    expect(withFeed.view()).toMatch(/^No external events are stored\./);
    expect(withFeed.host.requests).toEqual([]);
    await withFeed.host.dispose();
    expect(withFeed.host.commands.size + withFeed.host.sidebar.size).toBe(0);
  });

  it("aligns the stored range to local days", () => {
    expect(syncWindow(NOW, "Europe/Rome")).toEqual({ from: Date.UTC(2021, 1, 7, 23), to: Date.UTC(2021, 8, 6, 22) });
  });
});

describe("Calendar: refresh external events", () => {
  it("fetches the feed, stores a compact value, and shows the agenda", async () => {
    const { host, view } = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED) });
    await host.run(COMMANDS.refresh);
    expect(host.requests.map(({ url, method }) => `${method} ${url}`)).toEqual([`GET ${ADDRESS}`]);
    expect(view()).toBe(`Refreshed from calendar.google.com: 3 occurrences from 4 events in the feed.\n\n${AGENDA}`);
    const stored = JSON.stringify(host.storage.get(EXTERNAL_EVENTS_KEY));
    expect(stored).not.toContain("synthetic-token");
    expect(stored).not.toContain("Long ago");
    expect(Object.keys(host.storage.get(EXTERNAL_EVENTS_KEY) as object)).toEqual([
      "v", "fetchedAt", "from", "to", "truncated", "notices", "series",
    ]);

    const restarted = await start({ settings: { feedUrl: SETTING }, stored: Object.fromEntries(host.storage) });
    expect(restarted.view()).toBe(AGENDA);
    expect(restarted.host.requests).toEqual([]);

    const later = await start(
      { settings: { feedUrl: SETTING }, stored: Object.fromEntries(host.storage) },
      { now: () => NOW + 2 * 86_400_000, timeZone: () => "Europe/Rome" },
    );
    expect(later.view()).toContain("These events are more than a day old.");
    expect(later.view()).toContain("Fri 12 Mar 2021 (today)");
    expect(later.view()).not.toContain("Offsite");
  });

  it("names what to change for a missing, insecure, or unsupported address and sends nothing", async () => {
    const cases: [unknown, RegExp][] = [
      [undefined, /^No calendar feed is set\./],
      ["http://calendar.google.com/calendar/ical/synthetic-token/basic.ics", /must start with https:\/\/ or webcal:\/\//],
      ["https://calendar.example.test/synthetic-token.ics", /host calendar\.example\.test is not supported/],
    ];
    for (const [feedUrl, expected] of cases) {
      const { host, view } = await start({ settings: { feedUrl }, respond: answer(FEED) });
      const message = await failure(host.run(COMMANDS.refresh));
      expect(message).toMatch(expected);
      expect(message).not.toContain("synthetic-token");
      expect(view()).toContain(`Calendar: refresh external events failed. ${message}`);
      expect(host.requests).toEqual([]);
      expect(host.storage.size).toBe(0);
      expect(host.logs.some((entry) => entry.startsWith("error: Calendar: refresh external events failed."))).toBe(true);
    }
  });

  it("reports failed requests and unusable answers, and keeps the events it already has", async () => {
    const first = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED) });
    await first.host.run(COMMANDS.refresh);
    const stored = Object.fromEntries(first.host.storage);

    const missing = await start({ settings: { feedUrl: SETTING }, stored, respond: answer("", 404) });
    expect(await failure(missing.host.run(COMMANDS.refresh))).toMatch(/was not found \(HTTP 404\)/);
    expect(missing.view()).toContain("Calendar: refresh external events failed. The calendar feed was not found (HTTP 404).");
    expect(missing.view()).toContain(AGENDA);
    expect(missing.host.storage.get(EXTERNAL_EVENTS_KEY)).toEqual(stored[EXTERNAL_EVENTS_KEY]);

    const page = await start({ settings: { feedUrl: SETTING }, respond: answer("<html>Sign in</html>") });
    expect(await failure(page.host.run(COMMANDS.refresh))).toMatch(/did not return an iCalendar file/);
    expect(page.host.storage.size).toBe(0);

    const refused = await start({
      settings: { feedUrl: SETTING },
      respond: ({ url }) => {
        throw new Error(`Plugin denote.calendar is not allowed to access ${url}`);
      },
    });
    const message = await failure(refused.host.run(COMMANDS.refresh));
    expect(message).toBe("The calendar feed could not be fetched: Plugin denote.calendar is not allowed to access [address hidden]");
    expect(`${refused.view()}${refused.host.logs.join()}`).not.toContain("synthetic-token");

    const offline = await start({ settings: { feedUrl: SETTING }, without: ["network"] });
    expect(await failure(offline.host.run(COMMANDS.refresh))).toMatch(/needs the Network permission/);
  });
});

describe("Calendar: add today's external events to the current note", () => {
  const files = {
    "Notes/Today.md": "# Today\n",
    "Plans/Friday.md": "---\ndate: 2021-03-12\n---\nPlan\n",
    "Plans/Next year.md": "---\ndate: 2022-01-01\n---\n",
    "Assets/photo.png": "not text",
  };

  it("writes the block into the note opened or edited last and replaces it on the next run", async () => {
    const { host, view } = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED), files });
    await host.run(COMMANDS.refresh);
    await host.emit({ path: "Notes/Today.md", kind: "opened" });
    await host.emit({ path: "Assets/photo.png", kind: "opened" });
    await host.run(COMMANDS.addToNote);
    expect(host.files.get("Notes/Today.md")).toBe(`# Today\n\n${TODAY_BLOCK}`);
    expect(view()).toMatch(/^Added 2 external events of 2021-03-10 to Notes\/Today\.md\./);
    await host.run(COMMANDS.addToNote);
    expect(host.writes).toEqual(["Notes/Today.md"]);

    await host.emit({ path: "Plans/Friday.md", kind: "changed" });
    await host.run(COMMANDS.addToNote);
    const friday = `---\ndate: 2021-03-12\n---\nPlan\n\n${BLOCK_START}\n- 15:00-16:00 Review \\<\\!-- denote-calendar:external-events:end --> \\#tag\n${BLOCK_END}\n`;
    expect(host.files.get("Plans/Friday.md")).toBe(friday);
    host.files.set("Plans/Friday.md", friday.replace("- 15:00", "- edited by hand\n- 15:00"));
    await host.run(COMMANDS.addToNote);
    expect(host.files.get("Plans/Friday.md")).toBe(friday);

    await host.emit({ path: "Plans/Friday.md", kind: "closed" });
    host.files.set("Notes/Today.md", `Before\n${TODAY_BLOCK.replace("Offsite", "Stale")}After`);
    await host.run(COMMANDS.addToNote);
    expect(host.files.get("Notes/Today.md")).toBe(`Before\n${TODAY_BLOCK}After`);
    expect(host.files.get("Assets/photo.png")).toBe("not text");
  });

  it("writes a plain line for a day without events", async () => {
    const { host } = await start({
      settings: { feedUrl: SETTING }, respond: answer(FEED),
      files: { "Quiet.md": "---\ndate: 2021-03-20\n---\n" },
    });
    await host.run(COMMANDS.refresh);
    await host.emit({ path: "Quiet.md", kind: "saved" });
    await host.run(COMMANDS.addToNote);
    expect(host.files.get("Quiet.md")).toBe(
      `---\ndate: 2021-03-20\n---\n\n${BLOCK_START}\nNo external events on 2021-03-20.\n${BLOCK_END}\n`,
    );
  });

  it("explains what is missing and leaves the note alone", async () => {
    const { host, view } = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED), files });
    await host.emit({ path: "Notes/Today.md", kind: "opened" });
    expect(await failure(host.run(COMMANDS.addToNote))).toBe(
      'No external events are stored. Run "Calendar: refresh external events" first.',
    );
    await host.run(COMMANDS.refresh);
    await host.emit({ path: "Notes/Today.md", kind: "closed" });
    expect(await failure(host.run(COMMANDS.addToNote))).toBe(
      "No current note. Open or edit a Markdown note, then run this command again.",
    );
    await host.emit({ path: "Plans/Next year.md", kind: "opened" });
    expect(await failure(host.run(COMMANDS.addToNote))).toMatch(
      /^The stored external events cover 2021-02-08 to 2021-09-06, not 2022-01-01\./,
    );
    host.files.set("Broken.md", `Text\n${BLOCK_START}\n- lost\n`);
    await host.emit({ path: "Broken.md", kind: "opened" });
    expect(await failure(host.run(COMMANDS.addToNote))).toMatch(/Add the end marker or remove the start marker/);
    await host.emit({ path: "Gone.md", kind: "opened" });
    expect(await failure(host.run(COMMANDS.addToNote))).toBe("Gone.md does not exist");
    expect(view()).toMatch(/^Calendar: add today's external events to the current note failed\. Gone\.md does not exist/);
    expect(host.writes).toEqual([]);

    const readOnly = await start({ stored: Object.fromEntries(host.storage), files, without: ["workspaceWrite"] });
    await readOnly.host.emit({ path: "Notes/Today.md", kind: "opened" });
    expect(await failure(readOnly.host.run(COMMANDS.addToNote))).toMatch(/needs the Workspace write permission/);
    const blind = await start({ stored: Object.fromEntries(host.storage), files, without: ["noteEvents"] });
    expect(await failure(blind.host.run(COMMANDS.addToNote))).toMatch(/needs the Note events permission/);
  });
});

describe("Calendar: clear external events", () => {
  it("removes the stored events and resets the view", async () => {
    const { host, view } = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED) });
    await host.run(COMMANDS.refresh);
    await host.run(COMMANDS.clear);
    expect(host.storage.has(EXTERNAL_EVENTS_KEY)).toBe(false);
    expect(view()).toBe(
      'Cleared the stored external events.\n\nNo external events are stored.\nRun "Calendar: refresh external events" from the command palette.',
    );
  });
});

describe("Calendar: copy dated notes as iCalendar", () => {
  const request = {
    startDate: "2021-09-01",
    endDate: "2021-09-03",
    documents: [
      { path: "Daily/2021-09-01.md", title: "2021-09-01", frontmatter: "" },
      { path: "Projects/Launch.md", title: "Launch; plan", frontmatter: "---\ndate: 2021-09-02\n---" },
      { path: "Loose.md", title: "Loose", frontmatter: "" },
    ],
    skippedCount: 0,
    truncated: false,
  };

  it("needs one Calendar query, then copies the notes it showed", async () => {
    const host = createFakeHost();
    await plugin.activate(host.context);
    const provider = host.providers[0];
    if (!provider) throw new Error("No calendar provider");
    expect(await failure(host.run(COMMANDS.copyNotes))).toBe("Open Calendar once, then run this command again.");
    await provider.query({ ...request, view: "created", timeZone: "UTC" });
    expect(await failure(host.run(COMMANDS.copyNotes))).toBe("Open Calendar once, then run this command again.");

    await provider.query(request);
    await host.run(COMMANDS.copyNotes);
    expect(host.clipboard).toHaveLength(1);
    const lines = (host.clipboard[0] ?? "").split("\r\n");
    expect(lines.filter((line) => /^(BEGIN|END|DTSTART|DTEND|SUMMARY)/.test(line))).toEqual([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20210901", "DTEND;VALUE=DATE:20210902", "SUMMARY:2021-09-01", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20210902", "DTEND;VALUE=DATE:20210903", "SUMMARY:Launch\\; plan", "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(host.view(EXTERNAL_VIEW_ID)).toMatch(/^Copied 2 dated notes as iCalendar\./);

    await provider.query({ ...request, documents: [] });
    expect(await failure(host.run(COMMANDS.copyNotes))).toBe(
      "The dates shown last in Calendar have no daily or dated notes to copy.",
    );
    expect(host.clipboard).toHaveLength(1);
  });

  it("needs the clipboard permission", async () => {
    const host = createFakeHost({ without: ["clipboardWrite"] });
    await plugin.activate(host.context);
    await host.providers[0]?.query(request);
    expect(await failure(host.run(COMMANDS.copyNotes))).toMatch(/needs the Clipboard write permission/);
  });
});

describe("older approvals", () => {
  const request = { startDate: "2021-09-01", endDate: "2021-09-01", documents: [], skippedCount: 0, truncated: false };

  it("keeps the calendar working when only Calendar is approved", async () => {
    const host = createFakeHost({ without: ["commands", "sidebar", "noteEvents"], settings: { feedUrl: SETTING } });
    await plugin.activate(host.context);
    expect(host.providers).toHaveLength(1);
    expect(host.commands.size + host.sidebar.size).toBe(0);
    expect(host.storage.size).toBe(0);
    expect(host.logs).toEqual([
      "info: External calendars are off: the Commands and Sidebar permissions are not approved.",
    ]);
    const model = await host.providers[0]?.query(request);
    expect(model?.days[0]?.dailyNotePath).toBe("Daily/2021-09-01.md");
  });

  it("skips only the feature whose permission is missing", async () => {
    const quiet = await start({ settings: { feedUrl: SETTING }, respond: answer(FEED), without: ["sidebar"] });
    await quiet.host.run(COMMANDS.refresh);
    expect(quiet.host.storage.has(EXTERNAL_EVENTS_KEY)).toBe(true);
    expect(quiet.host.sidebar.size).toBe(0);

    const passive = await start({ stored: Object.fromEntries(quiet.host.storage), without: ["commands"] });
    expect(passive.host.commands.size).toBe(0);
    expect(passive.view()).toMatch(/^The Commands permission is not approved/);
    expect(passive.view()).toContain("  09:30-10:00  Team standup (Room 4)");
  });

  it("reports unreadable stored events and a failing view without stopping the calendar", async () => {
    const odd = await start({ stored: { [EXTERNAL_EVENTS_KEY]: { v: 99 } } });
    expect(odd.view()).toMatch(/^The stored external events could not be read\./);
    expect(odd.host.logs).toEqual(["warn: Stored external events have an unknown shape and were ignored."]);

    const host = createFakeHost();
    const sidebar = host.context.capabilities.sidebar;
    if (!sidebar) throw new Error("No sidebar");
    sidebar.register = () => {
      throw new Error("The view could not be drawn");
    };
    await plugin.activate(host.context);
    expect(host.logs).toEqual([
      'error: External calendars could not start. The calendar itself still works. {"error":"The view could not be drawn"}',
    ]);
    expect((await host.providers[0]?.query(request))?.days).toHaveLength(1);
  });
});
