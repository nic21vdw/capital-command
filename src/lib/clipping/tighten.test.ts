import { describe, expect, it } from "vitest";
import { joinSplitWords, keepSpans, moveWords, spansLength, tightenGraph } from "./tighten";

describe("taking out dead air", () => {
  it("shortens long pauses and leaves normal ones alone", () => {
    const spans = keepSpans([{ start: 4, end: 6 }, { start: 8, end: 8.4 }], 12);
    expect(spans).toHaveLength(2);
    expect(spans[0].end).toBeCloseTo(4.16);
    expect(spans[1].start).toBeCloseTo(5.84);
    expect(spansLength(spans)).toBeCloseTo(12 - 1.68);
  });

  it("opens on the first word and ends just after the last", () => {
    const spans = keepSpans([{ start: 0, end: 1.5 }, { start: 9, end: 12 }], 12);
    expect(spans).toEqual([{ start: 1.34, end: 9.16 }]);
  });

  it("keeps a clip with no silence, or nothing but silence, whole", () => {
    expect(keepSpans([], 10)).toEqual([{ start: 0, end: 10 }]);
    expect(spansLength(keepSpans([{ start: 0, end: 10 }], 10))).toBeLessThanOrEqual(10);
  });

  it("moves the words with the cut so captions stay on the voice", () => {
    const spans = [{ start: 0, end: 4 }, { start: 6, end: 10 }];
    const moved = moveWords([{ text: "a", start: 3, end: 3.4 }, { text: "gone", start: 4.5, end: 5 }, { text: "b", start: 6.5, end: 7 }], spans);
    expect(moved.map((word) => [word.text, word.start])).toEqual([["a", 3], ["b", 4.5]]);
  });

  it("joins every kept piece once", () => {
    expect(tightenGraph([{ start: 0, end: 4 }, { start: 6, end: 10 }])).toContain("concat=n=2:v=1:a=1");
  });

  it("puts split numbers and hyphenated words back together", () => {
    const words = ["$25", ",000", "on", "6", ".3", "sub", "-agents", "."].map((text, index) => ({ text, start: index, end: index + 0.5 }));
    expect(joinSplitWords(words).map((word) => word.text)).toEqual(["$25,000", "on", "6.3", "sub-agents", "."]);
  });
});
