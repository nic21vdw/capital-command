import { expect, it } from "vitest";
import {
  addToBank, axisStart, buildStoryCut, findClipThat, findQuote, groupSessions, momentsPrompt, numberScenes, pickReadyStory, readMoments, startedAtFromName,
  storyNeeds, toWindows, type Bank, type Moment, type Role, type Story
} from "@/lib/story/stream-bank";
import { planLongCut, planProblems } from "@/lib/story/long-cut";
import type { Word } from "@/lib/story/types";

const HOUR = 3600;
const start = startedAtFromName("2026-12-22 18-00-00.mp4")!;
const session = groupSessions([{ file: "a.mp4", startedAt: start, seconds: HOUR }, { file: "b.mp4", startedAt: start + HOUR, seconds: HOUR }])[0];
const zero = axisStart(session);

const speech = (from: number, text: string, step = 0.4): Word[] => text.split(" ").map((w, index) => ({ w, s: from + index * step, e: from + index * step + 0.3 }));

const moment = (id: string, from: number, seconds: number, role: Role, more: Partial<Moment> = {}): Moment => ({
  id, stream: session.id, in: from, out: from + seconds, role, line: id, score: 5, text: "", keep: { file: `${id}.mkv`, start: from - 8, end: from + seconds + 8 }, ...more
});

it("reads the start time from an OBS file name", () => {
  expect(startedAtFromName("2026-12-22 18-30-05.mkv")! - start).toBe(1805);
  expect(startedAtFromName("birthday.mp4")).toBeNull();
});

it("joins the pieces of one stream and splits separate streams", () => {
  const sessions = groupSessions([
    { file: "c.mp4", startedAt: start + 5 * HOUR, seconds: 60 },
    { file: "a.mp4", startedAt: start, seconds: 899.7 },
    { file: "b.mp4", startedAt: start + 900, seconds: 900 }
  ]);
  expect(sessions.map(({ pieces }) => pieces.length)).toEqual([2, 1]);
  expect(sessions[0].pieces[1].offset).toBe(899.7);
});

it("a restart in the middle keeps the real clock", () => {
  const [one] = groupSessions([{ file: "a.mp4", startedAt: start, seconds: 600 }, { file: "b.mp4", startedAt: start + 720, seconds: 600 }]);
  expect(one.pieces[1].offset).toBe(720);
  expect(one.seconds).toBe(1320);
});

it("hears clip that once per moment", () => {
  expect(findClipThat([...speech(10, "Clip that, clip that!"), ...speech(60, "clip it"), ...speech(90, "a paper clip fell")])).toHaveLength(2);
});

it("windows cover the whole stream with an overlap", () => {
  const words = Array.from({ length: 720 }, (_, index) => speech(zero + index * 10, "one two three")).flat();
  const windows = toWindows(words);
  expect(windows).toHaveLength(4);
  expect(windows[1].start < windows[0].end).toBe(true);
  expect(windows.at(-1)!.lines.at(-1)!.end).toBe(words.at(-1)!.e);
});

it("clip that is kept even when the model misses it", () => {
  const words = [...speech(zero + 100, "that dunk was the best thing I have seen all night"), ...speech(zero + 110, "clip that")];
  const [window] = toWindows(words);
  expect(momentsPrompt(window, session, [])).toContain("00:01:50");
  const [found] = readMoments('{"moments":[]}', window, session, words);
  expect(found.moment.marked).toBe(true);
  expect(found.moment.text).toContain("best thing");
});

it("model times are checked and land on whole lines", () => {
  const words = [...speech(zero + 100, "the goal tonight is a basketball game"), ...speech(zero + 106, "in one night and it has to be playable"), ...speech(zero + 130, "next thing")];
  const [window] = toWindows(words);
  const reply = JSON.stringify({ moments: [
    { story: "Basketball in one night", goal: "playable tonight", from: "00:01:41", to: "00:01:47", role: "goal", line: "sets the goal", score: 8 },
    { story: "Nope", from: "09:00:00", to: "09:01:00", role: "try", line: "outside", score: 8 },
    { story: "Nope", from: "banana", to: "00:01:50", role: "try", line: "bad time", score: 8 }
  ] });
  const found = readMoments(reply, window, session, words);
  expect(found).toHaveLength(1);
  expect(found[0].moment.text).toBe("the goal tonight is a basketball game in one night and it has to be playable");
});

it("a story collects moments from two streams and skips a repeat", () => {
  let bank: Bank = { streams: [], stories: [] };
  bank = addToBank(bank, [{ story: "Basketball in one night", goal: "playable", moment: moment("a", 100, 60, "goal") }]);
  bank = addToBank(bank, [{ story: "basketball in one night", goal: "", moment: moment("b", 90000, 60, "payoff") }, { story: "Other", goal: "", moment: moment("c", 105, 50, "try") }]);
  expect(bank.stories).toHaveLength(1);
  expect(bank.stories[0].moments.map(({ id }) => id)).toEqual(["a", "b"]);
});

const full = (): Story => ({
  id: "ball", title: "Basketball in one night", goal: "playable tonight",
  moments: [moment("goal", 1000, 120, "goal"), ...Array.from({ length: 8 }, (_, index) => moment(`try${index}`, 2000 + index * 500, 120, "try", { score: index + 1 })), moment("end", 9000, 120, "payoff", { score: 9 })]
});

it("a story is only ready with a goal, work, an ending and enough footage", () => {
  expect(storyNeeds(full())).toEqual([]);
  expect(storyNeeds({ ...full(), moments: [moment("x", 0, 60, "try")] })).toHaveLength(3);
  expect(pickReadyStory({ streams: [], stories: [{ ...full(), used: "yes" }] })).toBeNull();
  expect(pickReadyStory({ streams: [], stories: [full()] })?.id).toBe("ball");
});

it("the cut opens on the hook, fits the time and drops the weakest scenes first", () => {
  const words = speech(9010, "it actually works and it looks insane");
  const reply = JSON.stringify({
    hook: { id: "end", quote: "It actually works" },
    scenes: [...full().moments.map(({ id }, index) => ({ id, ...(index % 3 === 0 ? { chapter: `Part ${index}` } : {}) })), { id: "invented" }],
    voice: [{ before: "try7", line: "Then the walking broke." }, { before: "invented", line: "no" }],
    titles: ["I made a basketball game in one night"]
  });
  const { cut, scenes, voice } = buildStoryCut(reply, full(), words, { fps: 30, width: 1280, height: 720 });
  const plan = planLongCut(cut, words);
  expect(planProblems(cut, plan)).toEqual([]);
  expect(plan.runtimeSec).toBeLessThanOrEqual(900);
  expect(scenes[0].line).toContain("Opening");
  expect(scenes.map(({ id }) => id)).not.toContain("try0");
  expect(scenes.map(({ id }) => id)).toContain("try7");
  expect(voice).toHaveLength(1);
  expect(numberScenes(cut).items.map((item) => (item.kind === "clip" ? item.tag : ""))[2]).toBe("Scene 3");
});

it("with no answer the cut is still the story in order", () => {
  const { cut } = buildStoryCut(null, full(), [], { fps: 30, width: 1280, height: 720 });
  expect(cut.items.length).toBeGreaterThan(5);
});

it("an invented quote is not used", () => {
  expect(findQuote(speech(10, "it works"), "it never worked", 9, 20)).toBeNull();
});

it("footage shared by two moments plays once", () => {
  const story: Story = { ...full(), moments: [moment("one", 1000, 60, "goal"), moment("two", 1040, 60, "try"), moment("three", 1050, 48, "payoff")] };
  const { cut, scenes } = buildStoryCut(null, story, [], { fps: 30, width: 1280, height: 720 });
  expect(cut.items.map((item) => (item.kind === "clip" ? [item.in, item.out] : []))).toEqual([[1000, 1060], [1060, 1100]]);
  expect(scenes).toHaveLength(2);
});

it("a moment that ends where the next line starts does not take that line", () => {
  const words = [...speech(zero + 100, "one two three four five six seven eight nine ten eleven twelve"), ...speech(zero + 106, "the next thought")];
  const [window] = toWindows(words);
  const reply = JSON.stringify({ moments: [{ story: "S", from: "00:01:40", to: "00:01:46", role: "try", line: "x", score: 5 }] });
  expect(readMoments(reply, window, session, words)[0].moment.text).toMatch(/twelve$/);
});
