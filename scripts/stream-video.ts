import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rm, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { runClaudeCode } from "@/lib/ai/claudeCode";
import { atomicWriteJson } from "@/lib/storage/atomic-json";
import { planLongCut, type LongCut, type LongSource } from "@/lib/story/long-cut";
import { chapterBlock } from "@/lib/story/publish";
import { runProcess } from "@/lib/story/render";
import {
  addToBank, axisStart, buildStoryCut, CUT_SYSTEM, cutPrompt, groupSessions, KEEP_PAD_SEC, MIN_STREAM_SEC, MOMENTS_SYSTEM, momentsPrompt,
  numberScenes, pickReadyStory, placeWords, readMoments, SESSION_GAP_SEC, startedAtFromName, storyNeeds, storySeconds, toWindows,
  type Bank, type Moment, type Piece, type Story, type StreamSession
} from "@/lib/story/stream-bank";
import type { Word } from "@/lib/story/types";

const USAGE = `Usage: tsx scripts/stream-video.ts <tick|status|cut|final|clean> [--home folder] [--recordings folder]
  tick    follow new recordings, find moments, and make a rough cut once the stream is over
  status  what each story has and still needs
  cut     make the rough cut of one story now: --story id
  final   render the approved cut at full quality: --story id [--encoder nvenc]
  clean   list raw recordings that are safe to delete: [--days 14] [--apply]`;

const LOW_DISK_GB = 60;
const VIDEO = /\.(mp4|mkv|mov|flv)$/i;

type Settings = { recordings: string; since: number; device: "cpu" | "cuda"; model: string; python: string; minStreamSec: number };
type SeenPiece = { size: number; seconds?: number };
type StreamState = { windows: number[]; done?: boolean };
type Status = { at: string; phase: string; stream?: string; freeGb: number; warnings: string[] };

const exec = promisify(execFile);
const command = process.argv[2] ?? "";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const home = path.resolve(arg("home") ?? path.join(os.homedir(), "Videos", "stream videos"));
const at = (...parts: string[]) => path.join(home, ...parts);
const warnings: string[] = [];

async function readJson<T>(file: string, fallback: T): Promise<T> {
  if (!existsSync(file)) return fallback;
  return JSON.parse(await readFile(file, "utf8")) as T;
}

async function saveJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWriteJson(file, value);
}

async function settings(): Promise<Settings> {
  const stored = await readJson<Partial<Settings>>(at("settings.json"), {});
  const next: Settings = {
    recordings: arg("recordings") ?? stored.recordings ?? path.join(os.homedir(), "Videos"),
    since: stored.since ?? (arg("since") ? new Date(arg("since")!).getTime() / 1000 : Math.floor(Date.now() / 1000)),
    device: (arg("device") as Settings["device"]) ?? stored.device ?? "cpu",
    model: arg("model") ?? stored.model ?? "large-v3-turbo",
    python: stored.python ?? process.env.STREAM_VIDEO_PYTHON ?? "python",
    minStreamSec: Number(arg("min-stream-sec") ?? stored.minStreamSec ?? MIN_STREAM_SEC)
  };
  await saveJson(at("settings.json"), next);
  return next;
}

async function report(phase: string, stream?: string): Promise<void> {
  const disk = await statfs(home);
  const freeGb = Math.round((disk.bavail * disk.bsize) / 1e9);
  const low = freeGb < LOW_DISK_GB ? [`only ${freeGb} GB free, and a long stream can need 30 GB`] : [];
  await saveJson(at("status.json"), { at: new Date().toISOString(), phase, stream, freeGb, warnings: [...warnings, ...low] } satisfies Status);
  console.log(`${phase}${stream ? ` (${stream})` : ""}`);
}

async function sizeOf(file: string): Promise<number> {
  const handle = await open(file, "r");
  try {
    return (await handle.stat()).size;
  } finally {
    await handle.close();
  }
}

async function videoSeconds(file: string): Promise<number | null> {
  try {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
    const seconds = Number(stdout.trim());
    return seconds > 1 ? seconds : null;
  } catch {
    return null;
  }
}

async function finishedPieces(config: Settings): Promise<{ pieces: Piece[]; recording: boolean }> {
  const seen = await readJson<Record<string, SeenPiece>>(at("pieces.json"), {});
  const files = (await readdir(config.recordings))
    .filter((name) => VIDEO.test(name))
    .map((name) => ({ file: path.join(config.recordings, name), startedAt: startedAtFromName(name) }))
    .filter((entry): entry is { file: string; startedAt: number } => entry.startedAt !== null && entry.startedAt >= config.since)
    .sort((a, b) => a.startedAt - b.startedAt);
  const pieces: Piece[] = [];
  let recording = false;
  for (const [index, { file, startedAt }] of files.entries()) {
    const known = seen[file];
    const size = await sizeOf(file);
    const steady = known?.size === size;
    if (!steady) delete known?.seconds;
    const newest = index === files.length - 1;
    seen[file] = { ...known, size };
    if (newest && !steady) {
      recording = true;
      continue;
    }
    const seconds = known?.seconds ?? (await videoSeconds(file));
    if (!seconds) {
      warnings.push(`cannot read ${path.basename(file)}`);
      continue;
    }
    seen[file].seconds = seconds;
    pieces.push({ file, startedAt, seconds });
  }
  await saveJson(at("pieces.json"), seen);
  return { pieces, recording };
}

function runQuiet(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let tail = "";
    const child = spawn(bin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, OMP_NUM_THREADS: process.env.OMP_NUM_THREADS ?? "4" } });
    child.on("spawn", () => {
      try {
        if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
      } catch {
        warnings.push("could not lower the priority of a helper");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => (tail = (tail + chunk.toString("utf8")).slice(-1500)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(bin)} stopped with ${code}: ${tail.trim()}`))));
  });
}

async function pieceWords(piece: Piece, config: Settings): Promise<Word[]> {
  const base = path.basename(piece.file, path.extname(piece.file));
  const out = at("words", `${base}.json`);
  if (!existsSync(out)) {
    await mkdir(path.dirname(out), { recursive: true });
    const wav = at("words", `${base}.wav`);
    try {
      await runQuiet("ffmpeg", ["-v", "error", "-y", "-i", piece.file, "-vn", "-ac", "1", "-ar", "16000", wav]);
      await runQuiet(config.python, [path.join("scripts", "story", "transcribe.py"), wav, `${out}.part`, "--model", config.model, "--device", config.device]);
      await saveJson(out, JSON.parse(await readFile(`${out}.part`, "utf8")));
    } finally {
      await rm(wav, { force: true });
      await rm(`${out}.part`, { force: true });
    }
  }
  return (await readJson<{ words: Word[] }>(out, { words: [] })).words;
}

async function sessionWords(session: StreamSession, config: Settings): Promise<Word[]> {
  const words: Word[] = [];
  for (const piece of session.pieces) words.push(...placeWords(await pieceWords(piece, config), session, piece));
  return words;
}

async function ask(name: string, system: string, prompt: string): Promise<string | null> {
  const reply = at("asks", `${name}.reply.txt`);
  if (existsSync(reply)) return readFile(reply, "utf8");
  await mkdir(at("asks"), { recursive: true });
  await writeFile(at("asks", `${name}.prompt.txt`), `${system}\n\n---\n\n${prompt}`, "utf8");
  const text = await runClaudeCode({ system, prompt, timeoutMs: 15 * 60 * 1000 }, "STREAM_VIDEO_WRITER");
  if (text) await writeFile(reply, text, "utf8");
  else warnings.push(`Claude did not answer "${name}"; it is tried again on the next run`);
  return text;
}

async function keyframeBefore(file: string, seconds: number): Promise<number> {
  const from = Math.max(0, seconds - 20);
  const { stdout } = await exec("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0",
    "-read_intervals", `${from.toFixed(3)}%${(seconds + 0.05).toFixed(3)}`, "-i", file
  ], { maxBuffer: 32 * 1024 * 1024 });
  const keys = stdout.split(/\r?\n/).map((row) => row.split(",")).filter((row) => row[1]?.startsWith("K")).map((row) => Number(row[0])).filter((time) => time <= seconds + 0.001);
  return keys.length ? Math.max(...keys) : 0;
}

async function keepMoment(moment: Moment, session: StreamSession): Promise<LongSource> {
  const zero = axisStart(session);
  const from = Math.max(0, moment.in - zero - KEEP_PAD_SEC);
  const wanted = moment.out - zero + KEEP_PAD_SEC;
  const covering = session.pieces.filter((piece) => piece.offset < wanted && piece.offset + piece.seconds > from);
  const last = covering[covering.length - 1];
  const to = Math.min(wanted, last.offset + last.seconds);
  const file = at("moments", `${moment.id}.mkv`);
  const list = `${file}.txt`;
  await mkdir(path.dirname(file), { recursive: true });
  const first = covering[0];
  const start = await keyframeBefore(first.file, from - first.offset);
  const parts = covering.map((_, index) => (covering.length === 1 ? file : `${file}.${index}.mkv`));
  try {
    for (const [index, piece] of covering.entries()) {
      const skip = index === 0 ? start : 0;
      const seek = skip > 0 ? ["-ss", (skip + 0.02).toFixed(6)] : [];
      const seconds = Math.min(piece.seconds, to - piece.offset) - skip;
      await runQuiet("ffmpeg", ["-v", "error", "-y", ...seek, "-i", piece.file, "-t", seconds.toFixed(3), "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", parts[index]]);
    }
    if (parts.length > 1) {
      const entries = parts.map((part, index) => {
        const next = covering[index + 1];
        const length = next ? `\nduration ${(next.offset - covering[index].offset - (index === 0 ? start : 0)).toFixed(6)}` : "";
        return `file '${part.replace(/\\/g, "/").replace(/'/g, "'\\''")}'${length}`;
      });
      await writeFile(list, entries.join("\n"), "utf8");
      await runQuiet("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", file]);
    }
    const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=start_time:format=duration", "-of", "json", file]);
    const probe = JSON.parse(stdout) as { streams: Array<{ start_time?: string }>; format: { duration: string } };
    const lead = Number(probe.streams[0]?.start_time ?? 0) || 0;
    const expected = to - first.offset - start;
    if (Math.abs(Number(probe.format.duration) - lead - expected) > 1) throw new Error(`${moment.id} was saved as ${probe.format.duration} s instead of ${expected.toFixed(1)} s`);
    return { file, start: zero + first.offset + start - lead, end: zero + to };
  } finally {
    await rm(list, { force: true });
    if (parts.length > 1) await Promise.all(parts.map((part) => rm(part, { force: true })));
  }
}

async function logStream(session: StreamSession, ended: boolean, config: Settings): Promise<boolean> {
  const stateFile = at("streams", `${session.id}.json`);
  const state = await readJson<StreamState>(stateFile, { windows: [] });
  if (state.done) return true;
  await report("Turning speech into text", session.id);
  const words = await sessionWords(session, config);
  const covered = axisStart(session) + session.seconds;
  let bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  for (const window of toWindows(words)) {
    if (state.windows.includes(window.index) || (!ended && window.end > covered)) continue;
    await report(`Finding moments, part ${window.index + 1}`, session.id);
    const reply = await ask(`${session.id} part ${window.index + 1}`, MOMENTS_SYSTEM, momentsPrompt(window, session, bank.stories));
    if (reply === null) return false;
    bank = addToBank(bank, readMoments(reply, window, session, words));
    if (!bank.streams.includes(session.id)) bank.streams.push(session.id);
    for (const story of bank.stories) {
      for (const moment of story.moments) if (moment.stream === session.id && !moment.keep) moment.keep = await keepMoment(moment, session);
    }
    await saveJson(at("stories.json"), bank);
    state.windows.push(window.index);
    await saveJson(stateFile, state);
  }
  if (ended) await saveJson(stateFile, { ...state, done: true });
  return ended;
}

async function storyWords(story: Story): Promise<Word[]> {
  const pieces = await readJson<Record<string, SeenPiece>>(at("pieces.json"), {});
  const sessions = groupSessions(
    Object.entries(pieces).flatMap(([file, { seconds }]) => (seconds ? [{ file, seconds, startedAt: startedAtFromName(path.basename(file))! }] : []))
  );
  const words: Word[] = [];
  for (const session of sessions.filter(({ id }) => story.moments.some((moment) => moment.stream === id))) {
    for (const piece of session.pieces) {
      const stored = await readJson<{ words: Word[] }>(at("words", `${path.basename(piece.file, path.extname(piece.file))}.json`), { words: [] });
      words.push(...placeWords(stored.words, session, piece));
    }
  }
  return words;
}

async function render(folder: string, cutName: string, extra: string[]): Promise<void> {
  await runQuiet(process.execPath, [
    path.join("node_modules", "tsx", "dist", "cli.mjs"), path.join("scripts", "story-long.ts"), "render",
    "--cut", path.join(folder, cutName), "--words", path.join(folder, "words.json"), "--out", path.join(folder, path.basename(cutName, ".json")), ...extra
  ]);
}

async function sceneSheet(preview: string, cut: LongCut, words: Word[], out: string): Promise<void> {
  const items = planLongCut(cut, words).items.filter(({ item }) => item.kind === "clip");
  const stills: string[] = [];
  for (const [index, item] of items.entries()) {
    const still = `${out}.${String(index).padStart(3, "0")}.jpg`;
    await runProcess("ffmpeg", ["-v", "error", "-y", "-ss", ((item.timelineIn + item.timelineOut) / 2).toFixed(2), "-i", preview, "-frames:v", "1", "-vf", "scale=640:-2", still]);
    stills.push(still);
  }
  const columns = Math.min(4, Math.max(1, stills.length));
  await runProcess("ffmpeg", ["-v", "error", "-y", "-i", `${out}.%03d.jpg`, "-vf", `tile=${columns}x${Math.ceil(stills.length / columns)}:padding=8:color=white`, "-frames:v", "1", out]);
  await Promise.all(stills.map((still) => rm(still, { force: true })));
}

async function makeCut(story: Story, encoder: string[]): Promise<void> {
  const folder = at("videos", story.id);
  await mkdir(folder, { recursive: true });
  await report(`Cutting "${story.title}"`);
  const reply = await ask(`cut ${story.id}`, CUT_SYSTEM, cutPrompt(story));
  if (reply === null) return;
  const words = await storyWords(story);
  const result = buildStoryCut(reply, story, words, { fps: 30, width: 1920, height: 1080 });
  await saveJson(path.join(folder, "words.json"), { words });
  await saveJson(path.join(folder, "cut.json"), result.cut);
  await preview(story, folder, encoder, result);
}

async function preview(story: Story, folder: string, encoder: string[], extra?: Omit<ReturnType<typeof buildStoryCut>, "cut">): Promise<void> {
  const cut = await readJson<LongCut | null>(path.join(folder, "cut.json"), null);
  const { words } = await readJson<{ words: Word[] }>(path.join(folder, "words.json"), { words: [] });
  if (!cut) throw new Error(`No cut for ${story.id}.`);
  const small = numberScenes({ ...cut, width: 1280, height: 720 });
  await saveJson(path.join(folder, "rough cut.json"), small);
  await render(folder, "rough cut.json", ["--preview", ...encoder]);
  const file = path.join(folder, "rough cut", "preview.mp4");
  await sceneSheet(file, small, words, path.join(folder, "scenes.jpg"));
  const plan = planLongCut(small, words);
  const before = await readJson<Record<string, unknown>>(path.join(folder, "review.json"), {});
  await saveJson(path.join(folder, "review.json"), {
    ...before,
    ...(extra ? { scenes: extra.scenes, voice: extra.voice, titles: extra.titles } : {}),
    story: story.title,
    minutes: Number((plan.runtimeSec / 60).toFixed(1)),
    chapters: chapterBlock(plan.chapters),
    preview: file,
    sheet: path.join(folder, "scenes.jpg"),
    madeAt: new Date().toISOString()
  });
  const bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  const stored = bank.stories.find(({ id }) => id === story.id);
  if (stored) stored.used = stored.used ?? new Date().toISOString();
  await saveJson(at("stories.json"), bank);
  await report(`Rough cut ready: ${story.title}`);
}

async function tick(): Promise<void> {
  const config = await settings();
  const encoder = config.device === "cuda" ? ["--encoder", "nvenc"] : [];
  const { pieces, recording } = await finishedPieces(config);
  const now = Date.now() / 1000;
  let finishedOne = false;
  const sessions = groupSessions(pieces);
  for (const session of sessions) {
    if (session.seconds < config.minStreamSec) continue;
    const ended = !(recording && session === sessions.at(-1)) && now - (session.startedAt + session.seconds) > SESSION_GAP_SEC;
    const before = (await readJson<StreamState>(at("streams", `${session.id}.json`), { windows: [] })).done;
    if (!before && (await logStream(session, ended, config))) finishedOne = true;
  }
  const bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  const story = finishedOne && !recording ? pickReadyStory(bank) : null;
  if (story) await makeCut(story, encoder);
  else await report(recording ? "Following the recording" : warnings.length ? "Waiting to try again" : "Up to date");
}

async function status(): Promise<void> {
  const bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  for (const story of bank.stories) {
    const needs = storyNeeds(story);
    const state = story.used ? "cut made" : needs.length ? `needs: ${needs.join("; ")}` : "ready to cut";
    console.log(`${story.title} [${story.id}]: ${story.moments.length} moments, ${(storySeconds(story) / 60).toFixed(1)} min, ${new Set(story.moments.map(({ stream }) => stream)).size} streams, ${state}`);
  }
  const last = await readJson<Status | null>(at("status.json"), null);
  if (last) console.log(`Last run ${last.at}: ${last.phase}, ${last.freeGb} GB free${last.warnings.length ? `. Check: ${last.warnings.join("; ")}` : ""}`);
}

async function clean(): Promise<void> {
  const bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  const pieces = await readJson<Record<string, SeenPiece>>(at("pieces.json"), {});
  const sessions = groupSessions(
    Object.entries(pieces).flatMap(([file, { seconds }]) => (seconds ? [{ file, seconds, startedAt: startedAtFromName(path.basename(file))! }] : []))
  );
  const cutoff = Date.now() / 1000 - Number(arg("days") ?? 14) * 86400;
  let bytes = 0;
  for (const session of sessions) {
    const done = (await readJson<StreamState>(at("streams", `${session.id}.json`), { windows: [] })).done;
    const kept = bank.stories.flatMap(({ moments }) => moments).filter(({ stream }) => stream === session.id).every(({ keep }) => keep && existsSync(keep.file));
    if (!done || !kept || session.startedAt + session.seconds > cutoff) continue;
    for (const piece of session.pieces.filter(({ file }) => existsSync(file))) {
      const size = await sizeOf(piece.file);
      bytes += size;
      console.log(`${process.argv.includes("--apply") ? "deleted" : "would delete"} ${piece.file} (${(size / 1e9).toFixed(1)} GB)`);
      if (process.argv.includes("--apply")) await rm(piece.file);
    }
  }
  console.log(`${(bytes / 1e9).toFixed(1)} GB`);
}

async function main(): Promise<void> {
  if (!["tick", "status", "cut", "final", "clean"].includes(command)) throw new Error(USAGE);
  await mkdir(home, { recursive: true });
  if (command === "tick") return tick();
  if (command === "status") return status();
  if (command === "clean") return clean();
  const bank = await readJson<Bank>(at("stories.json"), { streams: [], stories: [] });
  const story = bank.stories.find(({ id }) => id === arg("story"));
  if (!story) throw new Error(`Stories: ${bank.stories.map(({ id }) => id).join(", ") || "none yet"}`);
  const encoder = arg("encoder") ? ["--encoder", arg("encoder")!] : [];
  const folder = at("videos", story.id);
  if (command === "final") return render(folder, "cut.json", encoder);
  if (existsSync(path.join(folder, "cut.json"))) return preview(story, folder, encoder);
  return makeCut(story, encoder);
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  if (command === "tick") {
    warnings.push(message);
    await report("Stopped on an error").catch(() => undefined);
  }
  process.exit(1);
});
