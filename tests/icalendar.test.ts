import { describe, expect, it } from "vitest";
import { daysFromCivil, isoDate, parseIsoDate, civilFromDays } from "../src/civilTime";
import {
  foldLine,
  MAX_EVENTS,
  parseCalendar,
  parseContentLine,
  unfoldLines,
  utf8Length,
  writeCalendar,
  type CalendarOccurrence,
  type ParseWindow,
} from "../src/icalendar";

const utc = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  Date.UTC(year, month - 1, day, hour, minute);
const dayNumber = (date: string) => {
  const parsed = parseIsoDate(date);
  if (!parsed) throw new Error(`Bad test date ${date}`);
  return daysFromCivil(parsed);
};
const YEAR: ParseWindow = { from: utc(2021, 1, 1), to: utc(2022, 1, 1), timeZone: "UTC" };

function event(...lines: string[]): string {
  return ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
}

function feed(...events: string[]): string {
  return `${["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Synthetic//EN", ...events, "END:VCALENDAR"].join("\r\n")}\r\n`;
}

function starts(occurrences: CalendarOccurrence[]): string[] {
  return occurrences.map(({ allDay, start }) =>
    allDay ? isoDate(civilFromDays(start)) : new Date(start).toISOString().slice(0, 16),
  );
}

describe("iCalendar content lines", () => {
  it("unfolds lines, reads quoted parameters, and keeps colons in values", () => {
    expect(unfoldLines("SUMMARY:Long ti\r\n tle\r\n\tcontinued\r\n\r\nUID:1\n")).toEqual([
      "SUMMARY:Long titlecontinued",
      "UID:1",
    ]);
    const line = parseContentLine('item1.DTSTART;TZID="Area/City: one";X-PARTS=a,"b;c":20210310T093000');
    expect(line?.name).toBe("DTSTART");
    expect(line?.parameters.get("TZID")).toBe("Area/City: one");
    expect(line?.parameters.get("X-PARTS")).toBe("a,b;c");
    expect(line?.value).toBe("20210310T093000");
    expect(parseContentLine("NO VALUE HERE")).toBeNull();
    expect(parseContentLine('DTSTART;TZID="unterminated:20210310')).toBeNull();
  });

  it("unescapes text and reduces it to one bounded line", () => {
    const { occurrences } = parseCalendar(
      feed(
        event(
          "UID:text-1",
          "DTSTART:20210310T093000Z",
          "SUMMARY:Planning\\, part one\\; a \\\\ b\\nnext with a title that is fol",
          " ded over two lines",
          "LOCATION:Room 4\\NSecond floor",
        ),
        event("UID:text-2", "DTSTART:20210311T093000Z", `SUMMARY:${"x".repeat(400)}`),
        event("UID:text-3", "DTSTART:20210312T093000Z"),
      ),
      YEAR,
    );
    expect(occurrences[0]?.title).toBe("Planning, part one; a \\ b next with a title that is folded over two lines");
    expect(occurrences[0]?.location).toBe("Room 4 Second floor");
    expect(occurrences[1]?.title).toHaveLength(200);
    expect(occurrences[1]?.title.endsWith("...")).toBe(true);
    expect(occurrences[2]?.title).toBe("(No title)");
  });
});

describe("iCalendar dates and time zones", () => {
  it("reads UTC, floating, zoned, and all-day values", () => {
    const { occurrences, notices } = parseCalendar(
      feed(
        event("UID:utc", "DTSTART:20210310T093000Z", "DTEND:20210310T101500Z", "SUMMARY:UTC"),
        event("UID:floating", "DTSTART:20210310T093000", "DURATION:PT45M", "SUMMARY:Floating"),
        event("UID:zoned", "DTSTART;TZID=Europe/Rome:20210310T093000", "DTEND;TZID=Europe/Rome:20210310T100000", "SUMMARY:Zoned"),
        event("UID:days", "DTSTART;VALUE=DATE:20210310", "DTEND;VALUE=DATE:20210312", "SUMMARY:Two days"),
        event("UID:day", "DTSTART;VALUE=DATE:20210311", "SUMMARY:One day"),
        event("UID:weeks", "DTSTART;VALUE=DATE:20210401", "DURATION:P1W", "SUMMARY:One week"),
      ),
      { ...YEAR, timeZone: "America/New_York" },
    );
    const byUid = new Map(occurrences.map((occurrence) => [occurrence.uid, occurrence]));
    expect(byUid.get("utc")).toMatchObject({ allDay: false, start: utc(2021, 3, 10, 9, 30), end: utc(2021, 3, 10, 10, 15) });
    expect(byUid.get("floating")).toMatchObject({ start: utc(2021, 3, 10, 14, 30), end: utc(2021, 3, 10, 15, 15) });
    expect(byUid.get("zoned")).toMatchObject({ start: utc(2021, 3, 10, 8, 30), end: utc(2021, 3, 10, 9, 0) });
    expect(byUid.get("days")).toMatchObject({ allDay: true, start: dayNumber("2021-03-10"), end: dayNumber("2021-03-12") });
    expect(byUid.get("day")).toMatchObject({ allDay: true, start: dayNumber("2021-03-11"), end: dayNumber("2021-03-12") });
    expect(byUid.get("weeks")).toMatchObject({ start: dayNumber("2021-04-01"), end: dayNumber("2021-04-08") });
    expect(notices).toEqual([]);
  });

  it("maps Windows and prefixed zone names and reports unknown ones", () => {
    const { occurrences, notices } = parseCalendar(
      feed(
        event("UID:windows", "DTSTART;TZID=W. Europe Standard Time:20210705T140000", "SUMMARY:Windows"),
        event("UID:prefixed", "DTSTART;TZID=/example.test/2021a/Europe/Rome:20210706T140000", "SUMMARY:Prefixed"),
        event("UID:unknown", "DTSTART;TZID=Nowhere/Invalid:20210707T140000", "SUMMARY:Unknown"),
      ),
      { ...YEAR, timeZone: "Asia/Tokyo" },
    );
    expect(starts(occurrences)).toEqual(["2021-07-05T12:00", "2021-07-06T12:00", "2021-07-07T05:00"]);
    expect(notices).toEqual(['Unknown time zone "Nowhere/Invalid": its times are read in Asia/Tokyo.']);
  });

  it("keeps the wall-clock time across daylight saving changes", () => {
    const { occurrences } = parseCalendar(
      feed(
        event("UID:weekly", "DTSTART;TZID=Europe/Rome:20210322T090000", "DTEND;TZID=Europe/Rome:20210322T100000", "RRULE:FREQ=WEEKLY;COUNT=3"),
        event("UID:gap", "DTSTART;TZID=Europe/Rome:20210328T023000", "SUMMARY:Skipped hour"),
        event("UID:twice", "DTSTART;TZID=Europe/Rome:20211031T023000", "SUMMARY:Repeated hour"),
        event("UID:autumn", "DTSTART;TZID=America/New_York:20211106T120000", "DURATION:P1D", "RRULE:FREQ=DAILY;COUNT=2"),
      ),
      YEAR,
    );
    const byUid = (uid: string) => occurrences.filter((occurrence) => occurrence.uid === uid);
    expect(starts(byUid("weekly"))).toEqual(["2021-03-22T08:00", "2021-03-29T07:00", "2021-04-05T07:00"]);
    expect(byUid("weekly").map(({ start, end }) => end - start)).toEqual([3_600_000, 3_600_000, 3_600_000]);
    expect(starts(byUid("gap"))).toEqual(["2021-03-28T01:30"]);
    expect(starts(byUid("twice"))).toEqual(["2021-10-31T00:30"]);
    // A nominal day lasts 25 hours when the clocks go back during it.
    expect(byUid("autumn").map(({ start, end }) => (end - start) / 3_600_000)).toEqual([25, 24]);
  });
});

describe("iCalendar recurrence", () => {
  const dates = (rule: string, start: string, window: ParseWindow = YEAR, extra: string[] = []) =>
    starts(parseCalendar(feed(event("UID:rule", `DTSTART;VALUE=DATE:${start}`, `RRULE:${rule}`, ...extra)), window).occurrences);

  it("expands daily and weekly rules", () => {
    expect(dates("FREQ=DAILY;INTERVAL=2;UNTIL=20210307", "20210301")).toEqual([
      "2021-03-01", "2021-03-03", "2021-03-05", "2021-03-07",
    ]);
    expect(dates("FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=5", "20210301")).toEqual([
      "2021-03-01", "2021-03-03", "2021-03-05", "2021-03-08", "2021-03-10",
    ]);
    expect(dates("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO", "20210803")).toEqual([
      "2021-08-03", "2021-08-08", "2021-08-17", "2021-08-22",
    ]);
    expect(dates("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU", "20210803")).toEqual([
      "2021-08-03", "2021-08-15", "2021-08-17", "2021-08-29",
    ]);
    expect(dates("FREQ=DAILY;BYDAY=SA,SU;COUNT=3", "20210306")).toEqual(["2021-03-06", "2021-03-07", "2021-03-13"]);
  });

  it("expands monthly rules by day of the month, weekday, and position", () => {
    expect(dates("FREQ=MONTHLY;COUNT=3", "20210131")).toEqual(["2021-01-31", "2021-03-31", "2021-05-31"]);
    expect(dates("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3", "20210131")).toEqual(["2021-01-31", "2021-02-28", "2021-03-31"]);
    expect(dates("FREQ=MONTHLY;BYMONTHDAY=1,15;COUNT=4", "20210101")).toEqual([
      "2021-01-01", "2021-01-15", "2021-02-01", "2021-02-15",
    ]);
    expect(dates("FREQ=MONTHLY;BYDAY=1MO;COUNT=3", "20210104")).toEqual(["2021-01-04", "2021-02-01", "2021-03-01"]);
    expect(dates("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", "20210129")).toEqual(["2021-01-29", "2021-02-26", "2021-03-26"]);
    expect(dates("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", "20210129")).toEqual([
      "2021-01-29", "2021-02-26", "2021-03-31",
    ]);
    expect(dates("FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13", "20200313")).toEqual(["2021-08-13"]);
  });

  it("expands yearly rules and skips ahead to the window", () => {
    expect(dates("FREQ=YEARLY", "16040615")).toEqual(["2021-06-15"]);
    expect(dates("FREQ=YEARLY", "20200229")).toEqual([]);
    expect(dates("FREQ=YEARLY", "20200229", { ...YEAR, from: utc(2024, 1, 1), to: utc(2025, 1, 1) })).toEqual(["2024-02-29"]);
    expect(dates("FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "20200308")).toEqual(["2021-03-14"]);
    expect(dates("FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15", "20190315")).toEqual(["2021-03-15"]);
    expect(dates("FREQ=YEARLY;INTERVAL=2", "20190615")).toEqual(["2021-06-15"]);
    expect(dates("FREQ=YEARLY;INTERVAL=2", "20200615")).toEqual([]);
  });

  it("counts the start date first and honours UNTIL in UTC, as a date, and as local time", () => {
    expect(dates("FREQ=WEEKLY;BYDAY=FR;COUNT=3", "20210301")).toEqual(["2021-03-01", "2021-03-05", "2021-03-12"]);
    const timed = (until: string) =>
      starts(
        parseCalendar(
          feed(event("UID:until", "DTSTART;TZID=Europe/Rome:20210301T090000", `RRULE:FREQ=DAILY;UNTIL=${until}`)),
          YEAR,
        ).occurrences,
      );
    expect(timed("20210303T080000Z")).toEqual(["2021-03-01T08:00", "2021-03-02T08:00", "2021-03-03T08:00"]);
    expect(timed("20210303T075959Z")).toEqual(["2021-03-01T08:00", "2021-03-02T08:00"]);
    expect(timed("20210302")).toEqual(["2021-03-01T08:00", "2021-03-02T08:00"]);
    expect(timed("20210302T090000")).toEqual(["2021-03-01T08:00", "2021-03-02T08:00"]);
    expect(timed("20200101T000000Z")).toEqual(["2021-03-01T08:00"]);
    expect(dates("FREQ=DAILY;UNTIL=20210301", "20210310")).toEqual(["2021-03-10"]);
  });

  it("shows an event once, with a notice, when a rule part is not supported", () => {
    const { occurrences, notices } = parseCalendar(
      feed(
        event("UID:a", "DTSTART;VALUE=DATE:20210301", "RRULE:FREQ=YEARLY;BYWEEKNO=20"),
        event("UID:b", "DTSTART:20210302T100000Z", "RRULE:FREQ=HOURLY;COUNT=5"),
        event("UID:c", "DTSTART;VALUE=DATE:20210303", "RRULE:FREQ=WEEKLY;BYDAY=1MO"),
        event("UID:d", "DTSTART;VALUE=DATE:20210304", "RRULE:FREQ=DAILY", "RRULE:FREQ=WEEKLY"),
        event("UID:e", "DTSTART;VALUE=DATE:20210305", "RRULE:FREQ=DAILY;UNTIL=soon"),
        event("UID:f", "DTSTART;VALUE=DATE:20210306", "RRULE:FREQ=YEARLY;BYWEEKNO=21"),
        event("UID:g", "DTSTART;VALUE=DATE:20210307", "RDATE;VALUE=DATE:20210309"),
      ),
      YEAR,
    );
    expect(starts(occurrences)).toEqual([
      "2021-03-01", "2021-03-02T10:00", "2021-03-03", "2021-03-04", "2021-03-05", "2021-03-06", "2021-03-07",
    ]);
    expect(notices).toEqual([
      "Unsupported repeat rule (BYWEEKNO): the event is shown once. (2 times)",
      "Unsupported repeat rule (FREQ=HOURLY): the event is shown once.",
      "Unsupported repeat rule (BYDAY): the event is shown once.",
      "Unsupported repeat rule (several RRULE lines): the event is shown once.",
      "Unsupported repeat rule (UNTIL): the event is shown once.",
      "Extra repeat dates (RDATE) are not supported and are not shown.",
    ]);
  });
});

describe("iCalendar overrides, exclusions, and cancellations", () => {
  it("applies EXDATE, moved occurrences, and cancelled occurrences", () => {
    const rome = (name: string, time: string) => `${name};TZID=Europe/Rome:${time}`;
    const { occurrences } = parseCalendar(
      feed(
        event(
          "UID:series", rome("DTSTART", "20210301T090000"), rome("DTEND", "20210301T100000"),
          "RRULE:FREQ=DAILY;COUNT=5", rome("EXDATE", "20210302T090000"), "SUMMARY:Standup",
        ),
        event(
          "UID:series", rome("RECURRENCE-ID", "20210303T090000"), rome("DTSTART", "20210303T150000"),
          rome("DTEND", "20210303T160000"), "SUMMARY:Standup (moved)", "LOCATION:Room 2",
        ),
        event("UID:series", "RECURRENCE-ID:20210304T080000Z", rome("DTSTART", "20210304T090000"), "STATUS:CANCELLED"),
        event("UID:gone", "DTSTART:20210301T120000Z", "STATUS:CANCELLED", "SUMMARY:Cancelled"),
        event("UID:orphan", rome("RECURRENCE-ID", "20210310T090000"), rome("DTSTART", "20210310T110000"), "SUMMARY:Orphan"),
      ),
      YEAR,
    );
    expect(occurrences.map(({ title, location }) => `${title}|${location}`)).toEqual([
      "Standup|", "Standup (moved)|Room 2", "Standup|", "Orphan|",
    ]);
    expect(starts(occurrences)).toEqual(["2021-03-01T08:00", "2021-03-03T14:00", "2021-03-05T08:00", "2021-03-10T10:00"]);
  });

  it("matches all-day exclusions and overrides by date and lets the last master win", () => {
    const { occurrences } = parseCalendar(
      feed(
        event("UID:days", "DTSTART;VALUE=DATE:20210301", "RRULE:FREQ=DAILY;COUNT=2", "SUMMARY:Old copy"),
        event(
          "UID:days", "DTSTART;VALUE=DATE:20210301", "RRULE:FREQ=DAILY;COUNT=4",
          "EXDATE;VALUE=DATE:20210302,20210304", "SUMMARY:Review",
        ),
        event("UID:days", "RECURRENCE-ID;VALUE=DATE:20210303", "DTSTART;VALUE=DATE:20210306", "SUMMARY:Review later"),
      ),
      YEAR,
    );
    expect(occurrences.map(({ title, start }) => `${title} ${isoDate(civilFromDays(start))}`)).toEqual([
      "Review 2021-03-01", "Review later 2021-03-06",
    ]);
  });

  it("ignores properties of nested components such as alarms", () => {
    const { occurrences } = parseCalendar(
      feed(
        event(
          "UID:alarm", "DTSTART:20210310T093000Z", "DTEND:20210310T100000Z", "SUMMARY:Meeting",
          "BEGIN:VALARM", "ACTION:DISPLAY", "SUMMARY:Reminder", "DURATION:PT5H", "TRIGGER:-PT15M", "END:VALARM",
        ),
      ),
      YEAR,
    );
    expect(occurrences).toEqual([
      { uid: "alarm", title: "Meeting", location: "", allDay: false, start: utc(2021, 3, 10, 9, 30), end: utc(2021, 3, 10, 10, 0) },
    ]);
  });
});

describe("iCalendar window and bounds", () => {
  it("keeps only occurrences that overlap the window", () => {
    const window: ParseWindow = { from: utc(2021, 3, 10), to: utc(2021, 3, 12), timeZone: "UTC" };
    const { occurrences } = parseCalendar(
      feed(
        event("UID:before", "DTSTART:20210309T220000Z", "DTEND:20210310T000000Z"),
        event("UID:into", "DTSTART:20210309T230000Z", "DTEND:20210310T010000Z"),
        event("UID:instant", "DTSTART:20210310T000000Z"),
        event("UID:after", "DTSTART:20210312T000000Z"),
        event("UID:day-before", "DTSTART;VALUE=DATE:20210309"),
        event("UID:day-span", "DTSTART;VALUE=DATE:20210308", "DTEND;VALUE=DATE:20210311"),
        event("UID:day-after", "DTSTART;VALUE=DATE:20210312"),
        event("UID:daily", "DTSTART;VALUE=DATE:20150101", "RRULE:FREQ=DAILY"),
      ),
      window,
    );
    expect(occurrences.map(({ uid }) => uid).sort()).toEqual(["daily", "daily", "day-span", "instant", "into"]);
  });

  it("refuses input that is too large or is not a calendar", () => {
    expect(() => parseCalendar("x".repeat(5 * 1024 * 1024 + 1), YEAR)).toThrow(/larger than 5 MiB/);
    expect(() => parseCalendar("<!doctype html><title>Sign in</title>", YEAR)).toThrow(/did not return an iCalendar file/);
  });

  it("stops at the event and occurrence limits and says so", () => {
    const many = Array.from({ length: MAX_EVENTS + 1 }, (_, index) =>
      event(`UID:many-${index}`, "DTSTART;VALUE=DATE:20210310"),
    );
    const capped = parseCalendar(feed(...many), YEAR);
    expect(capped.events).toBe(MAX_EVENTS);
    expect(capped.occurrences).toHaveLength(MAX_EVENTS);
    expect(capped.truncated).toBe(true);
    expect(capped.notices).toEqual([`The feed has more than ${MAX_EVENTS} events; the rest were ignored.`]);

    const long = parseCalendar(
      feed(event("UID:long", "DTSTART;VALUE=DATE:20210101", "RRULE:FREQ=DAILY")),
      { ...YEAR, to: utc(2025, 1, 1) },
    );
    expect(long.occurrences).toHaveLength(1_000);
    expect(long.truncated).toBe(true);
    expect(long.notices.join(" ")).toMatch(/repeats more than 1000 times/);
  });

  it("ends rules that never match or need too many steps", () => {
    const { occurrences, notices } = parseCalendar(
      feed(
        event("UID:never", "DTSTART;VALUE=DATE:20210105", "RRULE:FREQ=MONTHLY;BYMONTHDAY=31;BYMONTH=2"),
        event("UID:endless", "DTSTART:16010101T000000Z", "RRULE:FREQ=DAILY;COUNT=999999"),
        event("UID:broken", "DTSTART:20211340T000000Z", "SUMMARY:Bad date"),
      ),
      YEAR,
    );
    expect(starts(occurrences)).toEqual(["2021-01-05"]);
    expect(notices).toEqual([
      "An event without a readable start date was skipped.",
      "A repeating event has too many repeats to expand; later ones were left out.",
    ]);
  });

  it("reports a feed that ends inside an event", () => {
    const text = feed(event("UID:whole", "DTSTART;VALUE=DATE:20210310")).replace("END:VCALENDAR\r\n", "BEGIN:VEVENT\r\nUID:cut\r\n");
    const { occurrences, notices } = parseCalendar(text, YEAR);
    expect(occurrences).toHaveLength(1);
    expect(notices).toEqual(["The feed ends inside an event, so it may be incomplete."]);
  });
});

describe("iCalendar writer", () => {
  const notes = [
    { date: "2021-09-01", title: "Planning; notes, and more", path: "Projects/Planning.md" },
    { date: "2021-09-02", title: "Ω".repeat(60), path: "Daily/2021-09-02.md" },
  ];

  it("writes folded CRLF lines with stable identifiers", () => {
    const { text, written } = writeCalendar(notes, utc(2021, 9, 3, 12, 30), 1_000_000);
    expect(written).toBe(2);
    expect(text.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:")).toBe(true);
    expect(text.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const lines = text.split("\r\n");
    expect(Math.max(...lines.map(utf8Length))).toBeLessThanOrEqual(75);
    expect(lines).toContain("DTSTAMP:20210903T123000Z");
    expect(lines).toContain("DTSTART;VALUE=DATE:20210901");
    expect(lines).toContain("DTEND;VALUE=DATE:20210902");
    expect(lines).toContain("SUMMARY:Planning\\; notes\\, and more");
    const uids = lines.filter((line) => line.startsWith("UID:"));
    expect(uids[0]).toMatch(/^UID:20210901-[0-9a-f]{16}@denote\.calendar$/);
    expect(new Set(uids).size).toBe(2);
    expect(writeCalendar(notes, utc(2030, 1, 1), 1_000_000).text.split("\r\n").filter((line) => line.startsWith("UID:"))).toEqual(uids);
  });

  it("folds on character boundaries", () => {
    expect(utf8Length("aΩ€😀")).toBe(10);
    const folded = foldLine(`SUMMARY:${"€".repeat(40)}`);
    expect(folded.split("\r\n ").map(utf8Length)).toEqual([74, 54]);
    expect(unfoldLines(folded)).toEqual([`SUMMARY:${"€".repeat(40)}`]);
  });

  it("round-trips through the parser", () => {
    const { text } = writeCalendar(notes, utc(2021, 9, 3), 1_000_000);
    const { occurrences, notices } = parseCalendar(text, YEAR);
    expect(notices).toEqual([]);
    expect(occurrences.map(({ title, allDay, start, end }) => ({ title, allDay, start, end }))).toEqual(
      notes.map(({ title, date }) => ({ title, allDay: true, start: dayNumber(date), end: dayNumber(date) + 1 })),
    );
  });

  it("stops before the byte limit and still closes the calendar", () => {
    const whole = writeCalendar(notes, 0, 1_000_000).text;
    const { text, written } = writeCalendar(notes, 0, utf8Length(whole) - 1);
    expect(written).toBe(1);
    expect(utf8Length(text)).toBeLessThan(utf8Length(whole));
    expect(text.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
  });
});
