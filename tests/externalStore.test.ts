import { describe, expect, it } from "vitest";
import { decodeEvents, encodeEvents, STORED_BYTES_LIMIT, type ExternalEvents } from "../src/externalStore";
import { utf8Length, type CalendarOccurrence } from "../src/icalendar";

const HOUR = 3_600_000;
const BASE = Date.UTC(2021, 2, 10, 9, 0);

function timed(index: number, title = "Standup"): CalendarOccurrence {
  return { uid: "series@example.test", title, location: "Room 4", allDay: false, start: BASE + index * 24 * HOUR, end: BASE + index * 24 * HOUR + HOUR };
}

function events(occurrences: CalendarOccurrence[]): ExternalEvents {
  return { fetchedAt: BASE, from: BASE - 30 * 24 * HOUR, to: BASE + 180 * 24 * HOUR, truncated: false, notices: ["A notice."], occurrences };
}

const bytes = (value: unknown) => utf8Length(JSON.stringify(value));

describe("external event storage", () => {
  it("round-trips through JSON and groups occurrences of one event", () => {
    const allDay: CalendarOccurrence = { uid: "trip@example.test", title: "Trip Ω", location: "", allDay: true, start: 18_690, end: 18_692 };
    const input = events([allDay, ...Array.from({ length: 200 }, (_, index) => timed(index)), timed(3, "Standup (moved)")]);
    const { value, stored } = encodeEvents(input);
    expect(stored).toBe(202);
    expect(value.series.map(({ t, o }) => `${t}:${o.length / 2}`)).toEqual(["Trip Ω:1", "Standup:200", "Standup (moved):1"]);
    expect(bytes(value)).toBeLessThan(6_000);
    const decoded = decodeEvents(JSON.parse(JSON.stringify(value)));
    expect(decoded).toEqual({
      ...input,
      occurrences: [...input.occurrences].sort((left, right) =>
        (left.allDay ? left.start * 24 * HOUR : left.start) - (right.allDay ? right.start * 24 * HOUR : right.start),
      ),
    });
  });

  it("leaves out the latest occurrences when the value would be too large", () => {
    const occurrences = Array.from({ length: 400 }, (_, index) => ({ ...timed(index), uid: `event-${index}@example.test`, title: `Event ${index} ${"Ω".repeat(40)}` }));
    const limit = 16 * 1024;
    const { value, stored } = encodeEvents(events([...occurrences].reverse()), limit);
    expect(stored).toBeGreaterThan(50);
    expect(stored).toBeLessThan(400);
    expect(bytes(value)).toBeLessThanOrEqual(limit);
    expect(value.truncated).toBe(true);
    expect(value.notices).toEqual([
      "A notice.",
      `Plugin storage holds the first ${stored} of 400 occurrences; the latest ones were left out.`,
    ]);
    expect(decodeEvents(value)?.occurrences.map(({ uid }) => uid)).toEqual(
      occurrences.slice(0, stored).map(({ uid }) => uid),
    );
  });

  it("stays inside the host limit for the largest parsed feed", () => {
    const occurrences = Array.from({ length: 20_000 }, (_, index) => ({ ...timed(index % 200), uid: `event-${index}@example.test`, title: "T".repeat(200), location: "L".repeat(120) }));
    const { value, stored } = encodeEvents(events(occurrences));
    expect(stored).toBeLessThan(20_000);
    expect(bytes(value)).toBeLessThanOrEqual(STORED_BYTES_LIMIT);
    expect(STORED_BYTES_LIMIT).toBeLessThan(256 * 1024);
  });

  it("refuses values it did not write", () => {
    const { value } = encodeEvents(events([timed(0)]));
    expect(decodeEvents(value)).not.toBeNull();
    for (const broken of [
      null, "text", [], {}, { ...value, v: 2 }, { ...value, fetchedAt: "now" }, { ...value, notices: [1] },
      { ...value, series: [{ u: "x", t: "y", l: "", d: 2, o: [] }] },
      { ...value, series: [{ u: "x", t: "y", l: "", d: 0, o: [1] }] },
      { ...value, series: [{ u: "x", t: "y", l: "", d: 0, o: [2, 1] }] },
      { ...value, series: [{ u: "x", t: "y", l: "", d: 0, o: [1, 1.5] }] },
      { ...value, series: [{ u: 1, t: "y", l: "", d: 0, o: [] }] },
    ]) {
      expect(decodeEvents(broken)).toBeNull();
    }
  });
});
