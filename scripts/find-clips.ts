import { config } from "dotenv";
import path from "node:path";
config({ path: path.join(process.cwd(), ".env"), quiet: true });
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { claudeCodeModel, runClaudeCode } from "@/lib/ai/claudeCode";
import { extractEnergy } from "@/lib/clipping/analysis";
import { planClipFraming } from "@/lib/clipping/autoframe";
import { buildAss, buildClipTitleDialogue, chunkWords, spokenWords, windowSegments } from "@/lib/clipping/captions";
import { centerBlurVideoTopFrac } from "@/lib/clipping/centerBlur";
import { clipLengthBounds } from "@/lib/clipping/clip-length";
import { captionStyleForPreset } from "@/lib/clipping/editor";
import { intermediateVideoArgs } from "@/lib/clipping/encode";
import { probeDuration, probeVideoStream, runFfmpeg } from "@/lib/clipping/ffmpeg";
import { framingCaptionSpot, framingVideoTopFrac } from "@/lib/clipping/framing";
import { findMoments } from "@/lib/clipping/moment-finder";
import { renderCaptionedVertical } from "@/lib/clipping/render";
import { cutOut, findPauses, joinSplitWords, keepSpans, measureLevels, moveWords, renderTightened, spansLength } from "@/lib/clipping/tighten";
import { generateViralTitles } from "@/lib/clipping/titles";
import type { ClipCandidate } from "@/lib/clipping/types";
import { runProcess } from "@/lib/story/render";
import type { CaptionSegment } from "@/types/domain";

const USAGE = `Usage: tsx scripts/find-clips.ts <pick|look|render|auto> --out folder [options]
  pick    --words words.json [--loudness loudness.json] [--count 10] [--topic text]   writes picks.json
  look    --video stream.mp4     shows each pick's frames to Claude and marks what to drop
  render  --video stream.mp4 --words words.json [--only clip-1,clip-3]                writes one vertical file per pick
  auto    --recordings folder [--since 2026-12-29]   does all of it for each finished stream recording not done yet
Set CLAUDE_CODE_MODEL to compare models. Nothing here books or uploads.`;

/** What OBS names a recording. */
const STREAM_NAME = /^\d{4}-\d{2}-\d{2}[ _]\d{2}-\d{2}-\d{2}.*\.(mp4|mkv|mov)$/i;
const MIN_STREAM_SEC = 20 * 60;
const QUIET_MS = 10 * 60 * 1000;

type Look = { ok: boolean; note: string; private?: boolean };
type Picked = ClipCandidate & { /** Quiet stretches where the picture carries the joke stay in. */ keepPauses?: boolean; /** Parts to leave out, in the same seconds as start and end. */ skip?: Array<[number, number]>; text: string; look?: Look };
type Picks = { model: string; minutes: number; clips: Picked[]; marked: unknown[] };

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function need(name: string): string {
  const value = arg(name);
  if (!value) throw new Error(`--${name} is missing.\n${USAGE}`);
  return value;
}

const readJson = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;
const savePicks = (out: string, picks: Picks) => writeFile(path.join(out, "picks.json"), JSON.stringify(picks, null, 2), "utf8");

async function readWords(words: string): Promise<CaptionSegment[]> {
  const stored = await readJson<{ words: Array<{ w: string; s: number; e: number }> }>(words);
  return chunkWords(joinSplitWords(stored.words.map((word) => ({ text: word.w, start: word.s, end: word.e }))));
}

async function pick(out: string, words: string, count: number, loudnessFile?: string) {
  const segments = await readWords(words);
  const loudness = loudnessFile ? (await readJson<number[]>(loudnessFile)).map((rms, index) => ({ time: index * 0.5, rms })) : [];
  const started = Date.now();
  const found = await findMoments(segments, {
    count,
    bounds: clipLengthBounds(),
    topic: arg("topic"),
    loudness,
    log: (message) => console.log(message)
  });
  if (!found) throw new Error("No model answered.");
  const clips: Picked[] = found.clips.map((clip) => ({
    ...clip,
    text: windowSegments(segments, clip.start, clip.end).flatMap((segment) => segment.words).map((word) => word.text).join(" ")
  }));
  const titles = await generateViralTitles(clips.map((clip) => ({ id: clip.id, transcript: clip.text })));
  for (const clip of clips) clip.title = titles?.get(clip.id) ?? clip.title;
  await savePicks(out, { model: claudeCodeModel(), minutes: Math.round((Date.now() - started) / 6000) / 10, clips, marked: found.marked });
  for (const clip of clips) console.log(`${clip.id} ${clip.score} ${clip.start}-${clip.end} ${clip.title}`);
}

const LOOK_SYSTEM = `You check frames from one clip of a creator's livestream before it becomes a public Short. Open every picture with the Read tool. The frames run in order from the first second to the last. Judge only what you can see. You always return strict JSON.`;

async function look(out: string, video: string) {
  const picks = await readJson<Picks>(path.join(out, "picks.json"));
  for (const clip of picks.clips) {
    const dir = path.join(out, `frames ${clip.id}`);
    await mkdir(dir, { recursive: true });
    const names: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const at = clip.start + 0.5 + ((clip.end - clip.start - 1) * index) / 5;
      const name = `frame-${index + 1}.jpg`;
      await runFfmpeg(["-y", "-ss", at.toFixed(2), "-i", video, "-frames:v", "1", "-vf", "scale=1600:-2", "-q:v", "3", path.join(dir, name)]);
      names.push(name);
    }
    const reply = await runClaudeCode(
      {
        system: LOOK_SYSTEM,
        readDir: dir,
        prompt: `Frames: ${names.join(", ")}\nTitle: ${clip.title}\nWords: ${clip.text}\n\nAnswer: does the picture support the words, or is it blank, loading or unrelated? Is anything private readable: keys, passwords, email addresses, street addresses, payment details, private messages, work documents?\nReturn ONLY {"ok":true|false,"private":true|false,"note":"what is on screen and any problem, under 30 words"}`
      },
      "CLIP_WRITER"
    );
    const body = reply?.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
    clip.look = body ? (JSON.parse(body) as Look) : { ok: false, note: "not checked" };
    console.log(`${clip.id} ${clip.look.private ? "PRIVATE" : clip.look.ok ? "ok" : "problem"}: ${clip.look.note}`);
    await savePicks(out, picks);
  }
}

async function render(out: string, video: string, wordsFile: string, only?: string[]) {
  const segments = await readWords(wordsFile);
  const picks = await readJson<Picks>(path.join(out, "picks.json"));
  for (const clip of picks.clips) {
    if (only ? !only.includes(clip.id) : clip.look && (!clip.look.ok || clip.look.private)) continue;
    const section = path.join(out, `${clip.id} section.mp4`);
    const tight = path.join(out, `${clip.id} tight.mp4`);
    const captions = path.join(out, `${clip.id}.ass`);
    try {
      await runFfmpeg([
        "-y", "-ss", clip.start.toFixed(3), "-i", video, "-t", (clip.end - clip.start).toFixed(3),
        ...intermediateVideoArgs(), "-c:a", "aac", "-b:a", "320k", section
      ]);
      const source = await probeVideoStream(section);
      const spoken = spokenWords(windowSegments(segments, clip.start, clip.end));
      const pauses = clip.keepPauses ? [] : findPauses(await measureLevels(section), spoken);
      const skips = (clip.skip ?? []).map(([from, to]) => ({ start: from - clip.start, end: to - clip.start }));
      const spans = cutOut(keepSpans(pauses, await probeDuration(section)), skips);
      await renderTightened(section, tight, spans, source.fps ?? 30);
      const framing = await planClipFraming(tight);
      const style = { ...captionStyleForPreset(), ...framingCaptionSpot(framing?.framing) };
      const words = moveWords(spoken, spans);
      const frame = { width: 1080, height: 1920 };
      const top = framing ? framingVideoTopFrac(framing.framing, framing.target) : centerBlurVideoTopFrac(source, frame);
      const doc = buildAss(chunkWords(words, style.maxWordsPerCaption), style, frame.width, frame.height, true);
      const title = buildClipTitleDialogue(clip.title ?? "", frame.width, frame.height, 0, spansLength(spans), top);
      await writeFile(captions, `${doc}${title}\n`, "utf8");
      const name = `${clip.id} ${(clip.title ?? "clip").replace(/[^\w .-]+/g, "").trim()}.mp4`;
      await renderCaptionedVertical(tight, path.join(out, name), captions, true, framing ?? undefined, undefined, 0, { ...frame, fps: source.fps ?? 30 });
      console.log(`${name}: ${(clip.end - clip.start).toFixed(1)}s to ${spansLength(spans).toFixed(1)}s, ${framing?.framing.mode ?? "center-blur"}`);
    } finally {
      for (const scratch of [section, tight, captions]) await rm(scratch, { force: true });
    }
  }
}

async function transcribe(video: string, out: string) {
  const wav = path.join(out, "voice.wav");
  try {
    await runFfmpeg(["-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", wav]);
    const energy = await extractEnergy(wav);
    await writeFile(path.join(out, "loudness.json"), JSON.stringify(energy.map((entry) => entry.rms)), "utf8");
    await runProcess(process.env.STREAM_VIDEO_PYTHON ?? "python", [path.join("scripts", "story", "transcribe.py"), wav, path.join(out, "words.part")]);
    await writeFile(path.join(out, "words.json"), await readFile(path.join(out, "words.part")));
  } finally {
    for (const scratch of [wav, path.join(out, "words.part")]) await rm(scratch, { force: true });
  }
}

async function auto(home: string) {
  const folder = path.resolve(need("recordings"));
  const since = Date.parse(arg("since") ?? "") || 0;
  const names = (await readdir(folder)).filter((name) => STREAM_NAME.test(name)).sort();
  const files = await Promise.all(names.map(async (name) => ({ name, at: (await stat(path.join(folder, name))).mtimeMs })));
  if (files.some((entry) => Date.now() - entry.at < QUIET_MS)) return console.log("A recording is still being written. Nothing runs until it stops.");
  for (const { name, at } of files) {
    const out = path.join(home, path.parse(name).name);
    const video = path.join(folder, name);
    if (at < since || existsSync(path.join(out, "done.json"))) continue;
    const seconds = await probeDuration(video);
    if (seconds < MIN_STREAM_SEC) continue;
    console.log(`${name}: ${(seconds / 3600).toFixed(1)} hours`);
    await mkdir(out, { recursive: true });
    const words = path.join(out, "words.json");
    if (!existsSync(words)) await transcribe(video, out);
    if (!existsSync(path.join(out, "picks.json"))) {
      await pick(out, words, Math.min(20, Math.max(8, Math.round(seconds / 3600) * 2)), path.join(out, "loudness.json"));
    }
    await look(out, video);
    await render(out, video, words);
    await writeFile(path.join(out, "done.json"), JSON.stringify({ at: new Date().toISOString() }), "utf8");
  }
}

async function main() {
  const out = path.resolve(need("out"));
  await mkdir(out, { recursive: true });
  switch (process.argv[2]) {
    case "pick": return pick(out, need("words"), Number(arg("count") ?? 10), arg("loudness"));
    case "look": return look(out, need("video"));
    case "render": return render(out, need("video"), need("words"), arg("only")?.split(","));
    case "auto": return auto(out);
    default: throw new Error(USAGE);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
