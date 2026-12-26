import { describe, expect, it } from "vitest";
import { BLOCK_END, BLOCK_START, escapeMarkdown, noteLines, upsertBlock } from "../src/noteBlock";

const block = (eol: string, ...lines: string[]) => [BLOCK_START, ...lines, BLOCK_END].join(eol);

describe("managed note block", () => {
  it("appends the block after one blank line and keeps the note as it was", () => {
    expect(upsertBlock("# Today\n", ["- a"])).toBe(`# Today\n\n${block("\n", "- a")}\n`);
    expect(upsertBlock("# Today", ["- a"])).toBe(`# Today\n\n${block("\n", "- a")}\n`);
    expect(upsertBlock("# Today\n\n", ["- a"])).toBe(`# Today\n\n${block("\n", "- a")}\n`);
    expect(upsertBlock("# Today\n\n\n", ["- a"])).toBe(`# Today\n\n\n${block("\n", "- a")}\n`);
    expect(upsertBlock("", ["- a"])).toBe(`${block("\n", "- a")}\n`);
    expect(upsertBlock("# Today\r\nText\r\n", ["- a", "- b"])).toBe(`# Today\r\nText\r\n\r\n${block("\r\n", "- a", "- b")}\r\n`);
  });

  it("replaces only what is between the markers", () => {
    const before = "---\ndate: 2021-03-10\n---\n\tIntro  \n\n";
    const after = "\n\nOutro without a final newline \u00a0";
    const note = `${before}${block("\n", "- old", "", "stale text")}${after}`;
    const next = upsertBlock(note, ["- new"]);
    expect(next).toBe(`${before}${block("\n", "- new")}${after}`);
    expect(upsertBlock(next, ["- new"])).toBe(next);
    const inline = `Start ${BLOCK_START}old${BLOCK_END} end`;
    expect(upsertBlock(inline, ["- x"])).toBe(`Start ${block("\n", "- x")} end`);
    const windows = `Intro\r\n${block("\r\n", "- old")}\r\nOutro\r\n`;
    expect(upsertBlock(windows, ["- new"])).toBe(`Intro\r\n${block("\r\n", "- new")}\r\nOutro\r\n`);
  });

  it("uses the first block and refuses a start marker without an end", () => {
    const twice = `${block("\n", "- one")}\n${block("\n", "- two")}\n`;
    expect(upsertBlock(twice, ["- new"])).toBe(`${block("\n", "- new")}\n${block("\n", "- two")}\n`);
    expect(() => upsertBlock(`Text\n${BLOCK_START}\n- lost\n`, ["- new"])).toThrow(/without <!-- denote-calendar:external-events:end --> after it/);
    expect(() => upsertBlock(`${BLOCK_END}\n${BLOCK_START}\n`, ["- new"])).toThrow(/Add the end marker or remove the start marker/);
  });

  it("escapes feed text so it stays text", () => {
    expect(escapeMarkdown("a*b_c [x](y) <b> #tag ~~s~~ `code` $x$ \\ ![i](u)")).toBe(
      "a\\*b\\_c \\[x\\](y) \\<b> \\#tag \\~\\~s\\~\\~ 'code' \\$x\\$ \\\\ \\!\\[i\\](u)",
    );
    for (const marker of [BLOCK_START, BLOCK_END]) {
      expect(escapeMarkdown(`x ${marker} y`)).not.toContain(marker);
    }
  });

  it("formats entries as a list", () => {
    expect(
      noteLines(
        [
          { allDay: true, time: "", title: "Offsite", location: "" },
          { allDay: false, time: "09:30-10:00", title: "Team *standup*", location: "Room [4]" },
          { allDay: false, time: "18:00", title: "Departure", location: "" },
        ],
        "2021-03-10",
      ),
    ).toEqual(["- All day: Offsite", "- 09:30-10:00 Team \\*standup\\* (Room \\[4\\])", "- 18:00 Departure"]);
    expect(noteLines([], "2021-03-10")).toEqual(["No external events on 2021-03-10."]);
  });
});
