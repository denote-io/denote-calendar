import { describe, expect, it } from "vitest";
import { dayEntries, dayLabel, sidebarText } from "../src/agenda";
import type { CalendarOccurrence } from "../src/icalendar";

const utc = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  Date.UTC(year, month - 1, day, hour, minute);
const DAY = { year: 2021, month: 3, day: 10 };
const DAY_NUMBER = 18_696;

function occurrence(title: string, start: number, end: number, allDay = false, location = ""): CalendarOccurrence {
  return { uid: `${title}@example.test`, title, location, allDay, start, end };
}

describe("agenda of a day", () => {
  it("shows the local part of each occurrence, all-day entries first", () => {
    const occurrences = [
      occurrence("Late", utc(2021, 3, 10, 21, 0), utc(2021, 3, 11, 1, 0)),
      occurrence("Overnight", utc(2021, 3, 9, 20, 0), utc(2021, 3, 10, 6, 30)),
      occurrence("Ended at midnight", utc(2021, 3, 9, 20, 0), utc(2021, 3, 9, 23, 0)),
      occurrence("Moment", utc(2021, 3, 10, 11, 0), utc(2021, 3, 10, 11, 0)),
      occurrence("Standup", utc(2021, 3, 10, 8, 30), utc(2021, 3, 10, 9, 0), false, "Room 4"),
      occurrence("Whole week", utc(2021, 3, 8, 0, 0), utc(2021, 3, 15, 0, 0)),
      occurrence("Trip", DAY_NUMBER - 1, DAY_NUMBER + 1, true),
      occurrence("Yesterday", DAY_NUMBER - 1, DAY_NUMBER, true),
      occurrence("Tomorrow", DAY_NUMBER + 1, DAY_NUMBER + 2, true),
      occurrence("Next day", utc(2021, 3, 10, 23, 0), utc(2021, 3, 10, 23, 30)),
    ];
    expect(dayEntries(occurrences, DAY, "Europe/Rome").map(({ time, title, location }) => `${time}|${title}|${location}`)).toEqual([
      "|Trip|",
      "00:00-24:00|Whole week|",
      "00:00-07:30|Overnight|",
      "09:30-10:00|Standup|Room 4",
      "12:00|Moment|",
      "22:00-24:00|Late|",
    ]);
    expect(dayEntries(occurrences, DAY, "America/New_York").map(({ time, title }) => `${time} ${title}`)).toEqual([
      " Trip",
      "00:00-24:00 Whole week",
      "00:00-01:30 Overnight",
      "03:30-04:00 Standup",
      "06:00 Moment",
      "16:00-20:00 Late",
      "18:00-18:30 Next day",
    ]);
    expect(dayLabel(DAY)).toBe("Wed 10 Mar 2021");
  });
});

describe("External events view", () => {
  const base = { now: utc(2021, 3, 10, 8, 0), timeZone: "Europe/Rome", feedSet: true, commands: true, status: "" };
  const events = {
    fetchedAt: utc(2021, 3, 10, 7, 45), from: utc(2021, 2, 7, 23, 0), to: utc(2021, 9, 6, 22, 0),
    truncated: false, notices: [],
    occurrences: [
      occurrence("Standup", utc(2021, 3, 11, 8, 30), utc(2021, 3, 11, 9, 0), false, "Room 4"),
      occurrence("Trip", DAY_NUMBER, DAY_NUMBER + 1, true),
      occurrence("Far away", utc(2021, 3, 24, 8, 0), utc(2021, 3, 24, 9, 0)),
    ],
  };

  it("explains the empty states", () => {
    expect(sidebarText({ ...base, feedSet: false, events: null })).toBe(
      'No calendar feed is set.\nPaste the secret iCalendar address of your calendar into "Calendar feed address" in the plugin settings, then run "Calendar: refresh external events" from the command palette.',
    );
    expect(sidebarText({ ...base, events: null, status: "Cleared." })).toBe(
      'Cleared.\n\nNo external events are stored.\nRun "Calendar: refresh external events" from the command palette.',
    );
    expect(sidebarText({ ...base, commands: false, events: null })).toMatch(/^The Commands permission is not approved/);
  });

  it("lists the next 14 days grouped by day", () => {
    expect(sidebarText({ ...base, events })).toBe(
      [
        "Last refresh: Wed 10 Mar 2021, 08:45 (Europe/Rome)",
        "",
        "Next 14 days",
        "",
        "Wed 10 Mar 2021 (today)",
        "  All day  Trip",
        "",
        "Thu 11 Mar 2021 (tomorrow)",
        "  09:30-10:00  Standup (Room 4)",
        "",
        "Stored: 2021-02-08 to 2021-09-06.",
      ].join("\n"),
    );
  });

  it("cuts a very long day short", () => {
    const busy = Array.from({ length: 45 }, (_, index) =>
      occurrence(`Slot ${String(index).padStart(2, "0")}`, utc(2021, 3, 10, 9, index), utc(2021, 3, 10, 9, index + 1)),
    );
    const lines = sidebarText({ ...base, events: { ...events, occurrences: busy } }).split("\n");
    expect(lines.filter((line) => line.includes("Slot"))).toHaveLength(40);
    expect(lines).toContain("  ... and 5 more");
  });

  it("marks old data, a missing feed, notices, and an empty fortnight", () => {
    const text = sidebarText({
      ...base, now: utc(2021, 3, 25, 8, 0), feedSet: false, status: "Refresh failed.",
      events: { ...events, truncated: true, notices: ["Unsupported repeat rule (BYWEEKNO): the event is shown once."] },
    });
    expect(text).toBe(
      [
        "Refresh failed.",
        "",
        "Last refresh: Wed 10 Mar 2021, 08:45 (Europe/Rome)",
        'These events are more than a day old. Run "Calendar: refresh external events" to update them.',
        "No calendar feed is set, so these events cannot be refreshed.",
        "Some events are missing from this list. The notices below say why.",
        "",
        "Next 14 days",
        "",
        "No external events in the next 14 days.",
        "",
        "Notices",
        "- Unsupported repeat rule (BYWEEKNO): the event is shown once.",
        "",
        "Stored: 2021-02-08 to 2021-09-06.",
      ].join("\n"),
    );
  });
});
