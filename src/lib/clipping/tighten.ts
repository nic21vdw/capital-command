import { runFfmpeg } from "@/lib/clipping/ffmpeg";
import { intermediateVideoArgs } from "@/lib/clipping/encode";
import type { CaptionWord } from "@/types/domain";
import type { SilenceRange } from "@/lib/clipping/analysis";

/**
 * Takes the dead air out of a clip. The cuts come from measured silence, never
 * from transcript word edges: speech-to-text closes words a third of a second
 * early, and cutting there clips the end of what was said.
 */

export type KeepSpan = { start: number; end: number };

export const PAUSE_CUT_SEC = 0.65;
const PAUSE_KEEP_SEC = 0.16;
const MIN_SPAN_SEC = 0.35;
const JOIN_FADE_SEC = 0.012;

/** What is left of [0, duration] once long pauses are shortened. Pure. */
export function keepSpans(silences: SilenceRange[], duration: number): KeepSpan[] {
  const spans: KeepSpan[] = [];
  let from = 0;
  for (const silence of [...silences].sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, silence.start);
    const end = Math.min(duration, silence.end);
    if (end - start < PAUSE_CUT_SEC) continue;
    const cutFrom = start === 0 ? 0 : start + PAUSE_KEEP_SEC;
    const cutTo = end >= duration ? duration : end - PAUSE_KEEP_SEC;
    if (cutFrom - from >= MIN_SPAN_SEC) spans.push({ start: from, end: cutFrom });
    from = cutTo;
  }
  if (duration - from >= MIN_SPAN_SEC || !spans.length) spans.push({ start: from, end: duration });
  return spans;
}

export const LEVEL_STEP_SEC = 0.1;
const PAUSE_BELOW_SPEECH_DB = 10;

/**
 * Pauses in a clip, judged against how loud that clip's own speech is. A fixed
 * floor finds nothing under game sound or a room hum. A stretch counts only when
 * it is well under the speech AND no transcribed word sits in it. Pure.
 */
export function findPauses(levelsDb: number[], words: Array<{ start: number; end: number }>): SilenceRange[] {
  if (!levelsDb.length) return [];
  const speech = [...levelsDb].sort((a, b) => a - b)[Math.floor(levelsDb.length * 0.9)];
  const spoken = (time: number) => words.some((word) => time >= word.start && time < word.end);
  const pauses: SilenceRange[] = [];
  let from = -1;
  for (let index = 0; index <= levelsDb.length; index += 1) {
    const quiet =
      index < levelsDb.length &&
      levelsDb[index] < speech - PAUSE_BELOW_SPEECH_DB &&
      !spoken((index + 0.5) * LEVEL_STEP_SEC);
    if (quiet && from < 0) from = index;
    if (!quiet && from >= 0) {
      pauses.push({ start: from * LEVEL_STEP_SEC, end: index * LEVEL_STEP_SEC });
      from = -1;
    }
  }
  return pauses;
}

/** The loudness of a file in LEVEL_STEP_SEC steps, in dB. */
export async function measureLevels(inputPath: string): Promise<number[]> {
  const levels: number[] = [];
  await runFfmpeg(
    [
      "-hide_banner", "-i", inputPath, "-map", "a:0", "-af",
      `aresample=16000,aformat=channel_layouts=mono,asetnsamples=n=${16000 * LEVEL_STEP_SEC},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level`,
      "-f", "null", "-"
    ],
    {
      onLine: (line) => {
        const match = /RMS_level=(-?[\d.]+|-?inf|nan)/.exec(line);
        if (match) levels.push(Number.isFinite(Number(match[1])) ? Number(match[1]) : -120);
      }
    }
  );
  return levels;
}

/** Takes chosen parts out of what is kept. Pure. */
export function cutOut(spans: KeepSpan[], skips: KeepSpan[]): KeepSpan[] {
  return skips.reduce(
    (kept, skip) =>
      kept.flatMap((span) =>
        [
          { start: span.start, end: Math.min(span.end, skip.start) },
          { start: Math.max(span.start, skip.end), end: span.end }
        ].filter((part) => part.end - part.start >= 0.05)
      ),
    spans
  );
}

/** Moves words onto the shortened timeline. A word sitting in a removed pause is dropped. Pure. */
export function moveWords(words: CaptionWord[], spans: KeepSpan[]): CaptionWord[] {
  const moved: CaptionWord[] = [];
  let offset = 0;
  for (const span of spans) {
    for (const word of words) {
      const middle = (word.start + word.end) / 2;
      if (middle < span.start || middle >= span.end) continue;
      moved.push({
        ...word,
        start: offset + Math.max(0, word.start - span.start),
        end: offset + Math.min(span.end, word.end) - span.start
      });
    }
    offset += span.end - span.start;
  }
  return moved;
}

export const spansLength = (spans: KeepSpan[]) => spans.reduce((total, span) => total + span.end - span.start, 0);

export function tightenGraph(spans: KeepSpan[]): string {
  const parts = spans.flatMap((span, index) => {
    const length = span.end - span.start;
    const fades = `afade=t=in:d=${JOIN_FADE_SEC},afade=t=out:st=${(length - JOIN_FADE_SEC).toFixed(3)}:d=${JOIN_FADE_SEC}`;
    return [
      `[0:v]trim=start=${span.start.toFixed(3)}:end=${span.end.toFixed(3)},setpts=PTS-STARTPTS[v${index}]`,
      `[0:a]atrim=start=${span.start.toFixed(3)}:end=${span.end.toFixed(3)},asetpts=PTS-STARTPTS,${fades}[a${index}]`
    ];
  });
  return `${parts.join(";")};${spans.map((_, index) => `[v${index}][a${index}]`).join("")}concat=n=${spans.length}:v=1:a=1[v][a]`;
}

export async function renderTightened(inputPath: string, outputPath: string, spans: KeepSpan[], fps: number): Promise<void> {
  await runFfmpeg([
    "-y", "-i", inputPath, "-filter_complex", tightenGraph(spans), "-map", "[v]", "-map", "[a]",
    "-r", String(fps), ...intermediateVideoArgs(), "-c:a", "aac", "-b:a", "320k", outputPath
  ]);
}

/** Whisper splits "$25,000", "6.3" and "sub-agents" into pieces with a space between; captions need them whole. */
export function joinSplitWords<W extends { text: string; end: number }>(words: W[]): W[] {
  const joined: W[] = [];
  for (const word of words) {
    const last = joined[joined.length - 1];
    if (last && (/^([,.]\d|000\b)/.test(word.text) ? /\d$/.test(last.text) : /^-\w/.test(word.text))) {
      joined[joined.length - 1] = { ...last, text: last.text + word.text, end: word.end };
    } else joined.push(word);
  }
  return joined;
}
