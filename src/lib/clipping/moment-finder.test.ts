import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptionSegment } from "@/types/domain";
import { EDITOR_SYSTEM, finalists, findMoments, picksToCandidates, readMarked, readPicks, settlePick, splitParts, toSpeechLines } from "./moment-finder";

const ai = vi.hoisted(() => ({ prompts: [] as string[], scout: "[]" as string | null, editor: "[]" as string | null }));
vi.mock("@/lib/ai", () => ({
  aiConfigured: () => true,
  runAi: async (request: { system: string; messages: Array<{ content: string }> }) => {
    ai.prompts.push(request.messages[0].content);
    const text = request.system.startsWith("You are the final editor") ? ai.editor : ai.scout;
    return text === null ? null : { text, refused: false };
  }
}));

const bounds = { min: 15, preferredMax: 30, max: 45 };
const sentence = (start: number, text = "This is one whole sentence."): CaptionSegment => {
  const parts = text.split(" ");
  const words = parts.map((word, index) => ({ text: word, start: start + index * 0.5, end: start + index * 0.5 + 0.4 }));
  return { id: `s${start}`, start, end: start + parts.length * 0.5, text, words, enabled: true };
};
const stream = (seconds: number) => Array.from({ length: Math.floor(seconds / 5) }, (_, index) => sentence(index * 5));

describe("reading the stream", () => {
  it("breaks speech into whole sentences and flags the loud ones", () => {
    const loudness = Array.from({ length: 40 }, (_, index) => ({ time: index * 0.5, rms: index >= 10 && index < 14 ? -12 : -30 }));
    const lines = toSpeechLines([sentence(0), sentence(5), sentence(10)], loudness);
    expect(lines.map((line) => line.n)).toEqual([1, 2, 3]);
    expect(lines.map((line) => Boolean(line.loud))).toEqual([false, true, false]);
  });

  it("covers every line of a long stream, in parts that overlap", () => {
    const lines = toSpeechLines(stream(3 * 3600));
    const parts = splitParts(lines);
    expect(parts.length).toBeGreaterThan(6);
    expect(new Set(parts.flat().map((line) => line.n)).size).toBe(lines.length);
    expect(parts[1][0].n).toBeLessThan(parts[0][parts[0].length - 1].n);
  });

  it("ignores ranges that are not in the transcript", () => {
    expect(readMarked('[{"from":"L2","to":"L4","score":80},{"from":"L9","to":"L99"},{"from":"L5","to":"L3"}]', 10)).toHaveLength(1);
    expect(readPicks("no json here", 10)).toEqual([]);
  });

  it("keeps the better of two marks on the same moment", () => {
    const mark = (from: number, to: number, score: number) => ({ from, to, score, kind: "fail", why: "" });
    expect(finalists([mark(1, 6, 60), mark(2, 6, 90), mark(20, 24, 50)]).map((moment) => moment.score)).toEqual([90, 50]);
  });
});

describe("choosing", () => {
  const lines = toSpeechLines(stream(400));
  const pick = (from: number, to: number, value: number) => ({ from, to, title: `T${from}`, reason: "r", hook: value, payoff: value, standalone: value, specific: value });

  it("drops average moments instead of filling the count", () => {
    const clips = picksToCandidates([pick(1, 5, 60), pick(10, 14, 90)], lines, 10, bounds);
    expect(clips.map((clip) => clip.title)).toEqual(["T10"]);
  });

  it("never hands back two clips of the same seconds", () => {
    expect(picksToCandidates([pick(1, 5, 80), pick(2, 6, 90)], lines, 10, bounds).map((clip) => clip.title)).toEqual(["T2"]);
  });

  it("moves a pick whose copied words belong to another moment, and drops one it cannot place", () => {
    const talk = toSpeechLines([sentence(0, "Tell them to delete you."), sentence(5, "Yeah."), sentence(10, "Eight percent of a plan."), sentence(15, "No way."), sentence(20, "Goodbye everyone out there.")]);
    const wrong = { ...pick(1, 2, 90), opens: "eight percent of a plan" };
    expect(settlePick(wrong, talk)).toMatchObject({ from: 3, to: 4 });
    expect(settlePick({ ...wrong, from: 3, to: 4 }, talk)).toMatchObject({ from: 3, to: 4 });
    expect(settlePick({ ...wrong, from: 2, to: 3, opens: "Yeah. Eight percent of" }, talk)).toMatchObject({ from: 2, to: 3 });
    expect(settlePick({ ...wrong, opens: "never said this" }, talk)).toBeNull();
  });

  it("starts before the first word and ends after the last", () => {
    const [clip] = picksToCandidates([pick(3, 7, 90)], lines, 1, bounds);
    expect(clip.start).toBeLessThanOrEqual(lines[2].start);
    expect(clip.end).toBeGreaterThan(lines[6].end);
    expect(clip.end).toBeLessThan(lines[7].start);
  });

  it("tells the editor that fewer is fine and to cut private or work details", () => {
    expect(EDITOR_SYSTEM).toMatch(/Posting nothing is better/);
    expect(EDITOR_SYSTEM).toMatch(/engineering day job/);
  });
});

describe("the whole pass", () => {
  beforeEach(() => {
    ai.prompts.length = 0;
    ai.scout = "[]";
    ai.editor = "[]";
  });

  it("reads all of the stream before the editor sees only what was marked", async () => {
    ai.scout = '[{"from":"L10","to":"L14","kind":"fail","why":"it broke","score":88}]';
    ai.editor = '[{"from":"L10","to":"L14","title":"It Broke On Screen","reason":"r","hook":90,"payoff":90,"standalone":90,"specific":90}]';
    const found = await findMoments(stream(3600), { count: 5, bounds });
    expect(found?.clips.map((clip) => clip.title)).toEqual(["It Broke On Screen"]);
    expect(ai.prompts.length).toBe(4);
    expect(ai.prompts[ai.prompts.length - 1]).toContain("AT MOST 5");
  });

  it("tells a dull stream apart from a model that did not answer", async () => {
    expect(await findMoments(stream(3600), { count: 5, bounds })).toEqual({ clips: [], marked: [] });
    ai.scout = null;
    expect(await findMoments(stream(3600), { count: 5, bounds })).toBeNull();
  });
});
