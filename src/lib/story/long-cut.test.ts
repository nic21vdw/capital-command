import { expect, it } from "vitest";
import { cleanParts, itemTime, neededSections, pixelBox, planLongCut, planProblems, type LongCut } from "@/lib/story/long-cut";
import type { Word } from "@/lib/story/types";

const word = (w: string, s: number, e: number) => ({ w, s, e, p: 0.9 }) as Word;
const words = [word("Opus", 10.2, 10.6), word("built", 10.7, 11), word("this.", 11.1, 11.5), word("Look", 16, 16.3), word("at", 16.4, 16.5), word("it.", 16.6, 17)];

const cut = (items: LongCut["items"]): LongCut => ({
  title: "Test",
  width: 1920,
  height: 1080,
  fps: 30,
  sources: [{ file: "a.mp4", start: 0, end: 100 }],
  items
});

it("a long pause is cut and every part sits on a frame", () => {
  const parts = cleanParts(words, { kind: "clip", in: 10, out: 17.4 }, 30);
  expect(parts.length).toBe(2);
  expect(parts[0].out < 13 && parts[1].in > 14).toBe(true);
  for (const part of parts) {
    for (const edge of [part.in, part.out]) expect(Math.abs(edge * 30 - Math.round(edge * 30)) < 1e-6).toBe(true);
  }
});

it("a reaction marked none keeps its pause", () => {
  expect(cleanParts(words, { kind: "clip", in: 10, out: 17, clean: "none" }, 30)).toEqual([{ in: 10, out: 17 }]);
});

it("parts never overlap or leave the clip", () => {
  const parts = cleanParts(words, { kind: "clip", in: 10, out: 17.4, clean: "light" }, 30);
  parts.forEach((part, index) => {
    expect(part.in >= 10 - 1e-6 && part.out <= 17.4 + 1e-6 && part.out > part.in).toBe(true);
    if (index) expect(part.in >= parts[index - 1].out).toBe(true);
  });
});

it("chapters land on the edited timeline", () => {
  const plan = planLongCut(
    cut([
      { kind: "clip", in: 10, out: 17, clean: "none", chapter: "Hook" },
      { kind: "card", title: "The test", sec: 2, chapter: "The test" }
    ]),
    words
  );
  expect(plan.chapters.map((chapter) => chapter.seconds)).toEqual([0, 7]);
  expect(plan.runtimeSec).toBe(9);
});

it("a short cut and missing footage are reported", () => {
  const short = cut([{ kind: "clip", in: 90, out: 120, clean: "none" }]);
  const problems = planProblems(short, planLongCut(short, words)).join("\n");
  expect(problems).toMatch(/outside 30 to 60/);
  expect(problems).toMatch(/no source file covers/);
});

it("nearby clips share one download", () => {
  const sections = neededSections(cut([{ kind: "clip", in: 500, out: 510 }, { kind: "clip", in: 100, out: 110 }, { kind: "clip", in: 130, out: 140 }]));
  expect(sections).toEqual([{ in: 94, out: 146 }, { in: 494, out: 516 }]);
});

it("a caption follows the cuts before it", () => {
  const parts = [{ in: 10, out: 12 }, { in: 20, out: 22 }];
  expect(itemTime(parts, 21)).toBe(3);
  expect(itemTime(parts, 15)).toBe(2);
  expect(itemTime(parts, 30)).toBe(null);
});

it("a blur box covers the whole region it was asked for", () => {
  const box = pixelBox({ x: 0.1003, y: 0.1, w: 0.3, h: 0.3 }, { width: 1920, height: 1080 });
  expect(box.x).toBeLessThanOrEqual(0.1003 * 1920);
  expect(box.x + box.w).toBeGreaterThanOrEqual(0.4003 * 1920);
  expect(box.y).toBeLessThanOrEqual(108);
  expect(box.y + box.h).toBeGreaterThanOrEqual(432);
});
