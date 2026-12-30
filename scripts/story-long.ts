import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { assFilter } from "@/lib/clipping/caption-fonts";
import { MASTER_AUDIO_BITRATE } from "@/lib/clipping/encode";
import { itemAss, itemFilter, neededSections, planLongCut, planProblems, sourceFor, type LongCut, type PlannedItem, type Size } from "@/lib/story/long-cut";
import { buildSrt, chapterBlock } from "@/lib/story/publish";
import { loudnormFilter, measureLoudness, parseLoudnorm, runProcess } from "@/lib/story/render";
import type { Word } from "@/lib/story/types";

const USAGE = `Usage: tsx scripts/story-long.ts <plan|render> --cut cut.json --words words.json --out folder
  [--only 0,3,7] [--encoder x264|nvenc] [--parallel 2] [--preview]`;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const escapeFilterPath = (file: string) => file.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

function encoderArgs(encoder: string, preview: boolean): string[] {
  if (encoder === "nvenc") return ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", preview ? "32" : "20", "-b:v", "0", "-maxrate", "24M", "-bufsize", "48M"];
  return ["-c:v", "libx264", "-preset", preview ? "veryfast" : "medium", "-crf", preview ? "28" : "18"];
}

const sizes = new Map<string, Promise<Size>>();

function sourceSize(file: string): Promise<Size> {
  const known = sizes.get(file);
  if (known) return known;
  const probe = promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", file]).then(({ stdout }) => {
    const { width, height } = JSON.parse(stdout).streams[0];
    return { width, height };
  });
  sizes.set(file, probe);
  return probe;
}

async function renderItem(planned: PlannedItem, cut: LongCut, work: string, encoder: string, preview: boolean): Promise<string> {
  const name = `item-${String(planned.index).padStart(3, "0")}`;
  const target = path.join(work, `${name}.mkv`);
  const key = JSON.stringify([planned.item, planned.parts, cut.width, cut.height, cut.fps, cut.sources, encoder, preview]);
  const keyFile = path.join(work, `${name}.key`);
  if (existsSync(target) && existsSync(keyFile) && (await readFile(keyFile, "utf8")) === key) return target;
  const ass = itemAss(planned, cut.width, cut.height);
  const assFile = path.join(work, `${name}.ass`);
  if (ass) await writeFile(assFile, ass, "utf8");
  const overlay = ass ? assFilter(assFile, escapeFilterPath) : null;
  const seconds = planned.timelineOut - planned.timelineIn;
  let inputs: string[];
  let start = 0;
  let seek = 0;
  let size: Size = { width: cut.width, height: cut.height };
  if (planned.item.kind === "card") {
    inputs = [
      "-f", "lavfi", "-t", String(seconds), "-i", `color=c=0xF3F6FA:s=${cut.width}x${cut.height}:r=${cut.fps}`,
      "-f", "lavfi", "-t", String(seconds), "-i", "anullsrc=r=48000:cl=stereo"
    ];
  } else {
    const source = sourceFor(cut.sources, planned.item);
    if (!source) throw new Error(`No source covers item ${planned.index}.`);
    start = source.start;
    size = await sourceSize(source.file);
    const first = planned.parts[0].in - start;
    const last = planned.parts[planned.parts.length - 1].out - start;
    seek = Math.max(0, Math.floor((first - 1) * cut.fps) / cut.fps);
    inputs = ["-ss", seek.toFixed(4), "-t", (last - seek + 1).toFixed(4), "-i", source.file];
  }
  const filterFile = path.join(work, `${name}.filter`);
  await writeFile(filterFile, itemFilter(planned, cut, size, start, seek, overlay), "utf8");
  const partial = path.join(work, `${name}.partial.mkv`);
  await runProcess("ffmpeg", [
    "-hide_banner", "-v", "error", "-y", ...inputs,
    "-filter_complex_script", filterFile, "-map", "[vout]", "-map", "[aout]",
    ...encoderArgs(encoder, preview), "-pix_fmt", "yuv420p", "-r", String(cut.fps), "-g", String(cut.fps * 2), "-bf", "2",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "pcm_s16le", "-ar", "48000", partial
  ]);
  await rename(partial, target);
  await writeFile(keyFile, key, "utf8");
  return target;
}

async function assemble(files: string[], work: string, out: string): Promise<void> {
  const list = path.join(work, "items.txt");
  await writeFile(list, files.map((file) => `file '${path.resolve(file).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
  const base = ["-hide_banner", "-y", "-f", "concat", "-safe", "0", "-i", list];
  const measured = await runProcess("ffmpeg", [...base, "-vn", "-af", loudnormFilter(), "-f", "null", "-"]);
  const partial = `${out}.partial.mp4`;
  await runProcess("ffmpeg", [
    ...base, "-v", "error", "-map", "0:v", "-map", "0:a", "-c:v", "copy",
    "-af", `${loudnormFilter(parseLoudnorm(measured.stderr))},aresample=48000`,
    "-c:a", "aac", "-b:a", MASTER_AUDIO_BITRATE, "-ac", "2", "-movflags", "+faststart", partial
  ]);
  await rm(out, { force: true });
  await rename(partial, out);
}

function lowerPriority(): void {
  if (process.platform !== "win32") return;
  spawn("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${process.pid}).PriorityClass='BelowNormal'`], { windowsHide: true, stdio: "ignore" });
}

async function main() {
  const command = process.argv[2];
  const cutFile = arg("cut");
  const wordsFile = arg("words");
  const out = arg("out");
  if (!["plan", "render"].includes(command) || !cutFile || !wordsFile || !out) throw new Error(USAGE);
  const cut = JSON.parse(await readFile(cutFile, "utf8")) as LongCut;
  cut.sources = cut.sources.map((source) => ({ ...source, file: path.resolve(path.dirname(cutFile), source.file) }));
  const { words } = JSON.parse(await readFile(wordsFile, "utf8")) as { words: Word[] };
  const plan = planLongCut(cut, words);
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "plan.json"), JSON.stringify(plan, null, 1), "utf8");
  await writeFile(path.join(out, "sections.json"), JSON.stringify(neededSections(cut)), "utf8");
  await writeFile(path.join(out, "captions.srt"), buildSrt(plan.words), "utf8");
  await writeFile(path.join(out, "chapters.txt"), `${chapterBlock(plan.chapters)}\n`, "utf8");
  const problems = planProblems(cut, plan);
  console.log(`${plan.items.length} items, ${(plan.runtimeSec / 60).toFixed(1)} minutes, ${plan.chapters.length} chapters`);
  for (const problem of problems) console.log(`CHECK: ${problem}`);
  if (command === "plan") return;

  lowerPriority();
  const work = path.join(out, "work");
  await mkdir(work, { recursive: true });
  const only = arg("only")?.split(",").map(Number);
  const wanted = only ? plan.items.filter((item) => only.includes(item.index)) : plan.items;
  const encoder = arg("encoder") ?? "x264";
  const preview = process.argv.includes("--preview");
  const files = new Array<string>(wanted.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Number(arg("parallel") ?? 2)) }, async () => {
      while (next < wanted.length) {
        const mine = next++;
        files[mine] = await renderItem(wanted[mine], cut, work, encoder, preview);
        console.log(`item ${wanted[mine].index} done (${++done}/${wanted.length})`);
      }
    })
  );
  const target = path.join(out, only ? "sample.mp4" : preview ? "preview.mp4" : "long cut.mp4");
  await assemble(files, work, target);
  const loudness = await measureLoudness(target);
  console.log(`${target}: ${((await stat(target)).size / 1e6).toFixed(0)} MB, ${loudness.integrated} LUFS, ${loudness.truePeak} dBTP`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
