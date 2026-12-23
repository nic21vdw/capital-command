import { cleanRange, detectDisfluencies, type CleanupOptions } from "@/lib/story/cleanup";
import { SCALE_FLAGS } from "@/lib/clipping/encode";
import { timelineWords, type TimelineWord } from "@/lib/story/edl";
import type { Chapter, EdlSegment, Word } from "@/lib/story/types";

export type CleanLevel = "none" | "light" | "full";

export type Region = { x: number; y: number; w: number; h: number; from?: number; to?: number };

export type LongCaption = { at: number; sec: number; text: string };

export type LongClip = {
  kind: "clip";
  in: number;
  out: number;
  chapter?: string;
  label?: string;
  tag?: string;
  clean?: CleanLevel;
  zoom?: { x: number; y: number; scale: number };
  blur?: Region[];
  mute?: Array<{ from: number; to: number }>;
  captions?: LongCaption[];
  note?: string;
};

export type LongCard = { kind: "card"; title: string; kicker?: string; sec: number; chapter?: string };

export type LongItem = LongClip | LongCard;

export type LongSource = { file: string; start: number; end?: number };

export type LongCut = {
  title: string;
  width: number;
  height: number;
  fps: number;
  minutes?: [number, number];
  sources: LongSource[];
  items: LongItem[];
};

export type Part = { in: number; out: number };

export type PlannedItem = { index: number; item: LongItem; parts: Part[]; timelineIn: number; timelineOut: number };

export type LongPlan = { items: PlannedItem[]; runtimeSec: number; chapters: Chapter[]; words: TimelineWord[] };

const CLEANUP: Record<Exclude<CleanLevel, "none">, CleanupOptions> = {
  light: { maxGapSec: 1.2, targetGapSec: 0.6, dramaticGapSec: 1, padSec: 0.12 },
  full: { maxGapSec: 0.7, targetGapSec: 0.35, dramaticGapSec: 0.7, padSec: 0.1 }
};

const MIN_PART_SEC = 0.2;
const MERGE_GAP_SEC = 0.25;
export const SECTION_PAD_SEC = 6;

const toFrame = (seconds: number, fps: number) => Math.round(seconds * fps) / fps;

export function cleanParts(words: Word[], clip: LongClip, fps: number): Part[] {
  const whole = [{ in: toFrame(clip.in, fps), out: toFrame(clip.out, fps) }];
  const level = clip.clean ?? "full";
  if (level === "none") return whole;
  const inside = words.filter((word) => word.s >= clip.in - 0.05 && word.e <= clip.out + 0.05);
  if (inside.length < 2) return whole;
  const flagged = new Map(level === "full" ? detectDisfluencies(inside).map((flag) => [flag.index, flag.kind] as const) : []);
  if (flagged.size === inside.length) return whole;
  const { ranges } = cleanRange(inside, 0, inside.length - 1, flagged, new Set(), CLEANUP[level]);
  const parts: Part[] = [];
  ranges.forEach((range, index) => {
    const start = index === 0 ? Math.min(range.start, clip.in + CLEANUP[level].targetGapSec) : range.start;
    const next = { in: toFrame(Math.max(clip.in, start), fps), out: toFrame(Math.min(clip.out, range.end), fps) };
    const previous = parts[parts.length - 1];
    if (previous && next.in - previous.out <= MERGE_GAP_SEC) previous.out = Math.max(previous.out, next.out);
    else if (next.out - next.in >= MIN_PART_SEC) parts.push(next);
  });
  if (parts.length === 0) return whole;
  const last = parts[parts.length - 1];
  last.out = toFrame(Math.min(clip.out, Math.max(last.out, Math.min(clip.out, last.out + CLEANUP[level].maxGapSec))), fps);
  return parts;
}

export function planLongCut(cut: LongCut, words: Word[]): LongPlan {
  const items: PlannedItem[] = [];
  const chapters: Chapter[] = [];
  const spoken: TimelineWord[] = [];
  let cursor = 0;
  cut.items.forEach((item, index) => {
    const parts = item.kind === "clip" ? cleanParts(words, item, cut.fps) : [{ in: 0, out: toFrame(item.sec, cut.fps) }];
    const duration = parts.reduce((sum, part) => sum + part.out - part.in, 0);
    if (item.chapter) chapters.push({ seconds: Math.floor(cursor), title: item.chapter });
    if (item.kind === "clip") {
      let at = cursor;
      const segments = parts.map((part) => {
        const segment = { in: part.in, out: part.out, timelineIn: at, timelineOut: at + part.out - part.in, enabled: true };
        at = segment.timelineOut;
        return segment as EdlSegment;
      });
      spoken.push(...timelineWords(segments, words));
    }
    items.push({ index, item, parts, timelineIn: cursor, timelineOut: cursor + duration });
    cursor += duration;
  });
  return { items, runtimeSec: cursor, chapters, words: spoken };
}

export function planProblems(cut: LongCut, plan: LongPlan): string[] {
  const problems: string[] = [];
  const minutes = plan.runtimeSec / 60;
  const [least, most] = cut.minutes ?? [30, 60];
  if (minutes < least || minutes > most) problems.push(`runtime is ${minutes.toFixed(1)} minutes, outside ${least} to ${most}`);
  if (plan.chapters.length > 0) {
    if (plan.chapters[0].seconds !== 0) problems.push("the first chapter is not at 0:00");
    if (plan.chapters.length < 3) problems.push("YouTube needs at least 3 chapters");
    plan.chapters.forEach((chapter, index) => {
      const next = plan.chapters[index + 1]?.seconds ?? plan.runtimeSec;
      if (next - chapter.seconds < 10) problems.push(`chapter "${chapter.title}" is under 10 seconds`);
    });
  }
  const clips = cut.items.filter((item): item is LongClip => item.kind === "clip");
  for (const clip of clips) {
    if (clip.out <= clip.in) problems.push(`clip at ${clip.in} ends before it starts`);
    if (!sourceFor(cut.sources, clip)) problems.push(`no source file covers ${clip.in} to ${clip.out}`);
  }
  return problems;
}

export function neededSections(cut: LongCut, padSec = SECTION_PAD_SEC, joinSec = 30): Part[] {
  const windows = cut.items
    .filter((item): item is LongClip => item.kind === "clip")
    .map((clip) => ({ in: Math.max(0, Math.floor(clip.in - padSec)), out: Math.ceil(clip.out + padSec) }))
    .sort((a, b) => a.in - b.in);
  const merged: Part[] = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window.in <= last.out + joinSec) last.out = Math.max(last.out, window.out);
    else merged.push({ ...window });
  }
  return merged;
}

export function sourceFor(sources: LongSource[], clip: { in: number; out: number }): LongSource | null {
  return sources.find((source) => clip.in >= source.start - 0.01 && clip.out <= (source.end ?? Infinity) + 0.01) ?? null;
}

const fixed = (value: number) => value.toFixed(4);

export type Size = { width: number; height: number };

export function pixelBox(region: Region, size: Size) {
  const x = Math.max(0, 2 * Math.floor((region.x * size.width) / 2));
  const y = Math.max(0, 2 * Math.floor((region.y * size.height) / 2));
  const right = Math.min(size.width, 2 * Math.ceil(((region.x + region.w) * size.width) / 2));
  const bottom = Math.min(size.height, 2 * Math.ceil(((region.y + region.h) * size.height) / 2));
  return { x, y, w: Math.max(2, right - x), h: Math.max(2, bottom - y) };
}

function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${pad(Math.floor((cs % 360000) / 6000))}:${pad(Math.floor((cs % 6000) / 100))}.${pad(cs % 100)}`;
}

const plain = (text: string) => text.replace(/[{}\\]/g, "").replace(/\s+/g, " ").trim();

function assDocument(width: number, height: number, events: string[]): string {
  const size = (fraction: number) => Math.round(height * fraction);
  const ink = "&H003A2517";
  const blue = "&H00D47800";
  const paper = "&H00FFFFFF";
  const box = `100,100,0,0,3,${size(0.014)},0`;
  return `${[
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,Inter Overlay 800,${size(0.062)},${ink},${ink},${paper},${paper},0,0,0,0,${box},2,${size(0.12)},${size(0.12)},${size(0.09)},1`,
    `Style: Label,Inter Overlay 700,${size(0.03)},${blue},${blue},${paper},${paper},0,0,0,0,${box},7,${size(0.045)},${size(0.045)},${size(0.045)},1`,
    `Style: Kicker,Inter Overlay 700,${size(0.038)},${blue},${blue},${paper},${paper},0,0,0,0,100,100,2,0,1,0,0,5,0,0,0,1`,
    `Style: Title,Inter Overlay 800,${size(0.105)},${ink},${ink},${paper},${paper},0,0,0,0,100,100,-1,0,1,0,0,5,${size(0.15)},${size(0.15)},0,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events
  ].join("\n")}\n`;
}

const event = (from: number, to: number, style: string, text: string) => `Dialogue: 0,${assTime(from)},${assTime(to)},${style},,0,0,0,,${text}`;

export function itemTime(parts: Part[], source: number): number | null {
  let at = 0;
  for (const part of parts) {
    if (source < part.in) return at;
    if (source < part.out) return at + source - part.in;
    at += part.out - part.in;
  }
  return null;
}

export function itemAss(planned: PlannedItem, width: number, height: number): string | null {
  const { item, parts } = planned;
  const total = parts.reduce((sum, part) => sum + part.out - part.in, 0);
  if (item.kind === "card") {
    const x = Math.round(width / 2);
    const fade = "\\fad(180,140)";
    const events = [];
    if (item.kicker) events.push(event(0, total, "Kicker", `{${fade}\\pos(${x},${Math.round(height * 0.37)})}${plain(item.kicker).toUpperCase()}`));
    events.push(event(0, total, "Title", `{${fade}\\move(${x},${Math.round(height * 0.525)},${x},${Math.round(height * 0.515)},0,260)}${plain(item.title)}`));
    return assDocument(width, height, events);
  }
  const events: string[] = [];
  if (item.label) events.push(event(0.3, Math.min(total, 4.8), "Label", `{\\fad(160,120)}${plain(item.label)}`));
  if (item.tag) events.push(event(0, total, "Label", `{\\an9}${plain(item.tag)}`));
  for (const caption of item.captions ?? []) {
    const at = itemTime(parts, caption.at);
    if (at === null || at >= total) continue;
    events.push(event(at, Math.min(total, at + caption.sec), "Caption", `{\\fad(140,100)}${plain(caption.text)}`));
  }
  return events.length ? assDocument(width, height, events) : null;
}

export function itemFilter(planned: PlannedItem, cut: LongCut, size: Size, sourceStart: number, seek: number, ass: string | null): string {
  const { width, height, fps } = cut;
  const { item, parts } = planned;
  const lines: string[] = [];
  if (item.kind === "card") {
    lines.push(`[0:v]drawbox=x=0:y=ih-${Math.round(height * 0.012)}:w=iw:h=${Math.round(height * 0.012)}:color=0x0078D4:t=fill,${ass ? `${ass},` : ""}format=yuv420p[vout]`);
    lines.push("[1:a]anull[aout]");
    return lines.join(";\n");
  }
  const local = (time: number) => time - sourceStart - seek;
  let current = "base";
  lines.push(`[0:v]setpts=PTS-STARTPTS,fps=${fps}:start_time=0[${current}]`);
  (item.blur ?? []).forEach((region, index) => {
    const box = pixelBox(region, size);
    const next = `b${index}`;
    lines.push(`[${current}]split[${next}m][${next}c]`);
    lines.push(`[${next}c]crop=${box.w}:${box.h}:${box.x}:${box.y},scale=8:6:flags=area,scale=${box.w}:${box.h}:flags=bilinear[${next}s]`);
    lines.push(
      `[${next}m][${next}s]overlay=x=${box.x}:y=${box.y}:enable='between(t,${fixed(local(region.from ?? item.in))},${fixed(local(region.to ?? item.out))})'[${next}]`
    );
    current = next;
  });
  const n = parts.length;
  lines.push(`[${current}]split=${n}${parts.map((_, k) => `[vs${k}]`).join("")}`);
  const mutes = (item.mute ?? []).map((span) => `volume=0:enable='between(t,${fixed(local(span.from))},${fixed(local(span.to))})',`).join("");
  lines.push(`[0:a]asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,${mutes}aformat=channel_layouts=stereo,asplit=${n}${parts.map((_, k) => `[as${k}]`).join("")}`);
  parts.forEach((part, k) => {
    const from = local(part.in);
    const to = local(part.out);
    const seconds = part.out - part.in;
    const frames = Math.round(seconds * fps);
    const first = Math.round(from * fps);
    lines.push(`[vs${k}]trim=start_frame=${first}:end_frame=${first + frames},setpts=PTS-STARTPTS[v${k}]`);
    lines.push(
      `[as${k}]atrim=start=${fixed(from)}:end=${fixed(to)},asetpts=PTS-STARTPTS,afade=t=in:d=0.012,afade=t=out:st=${fixed(Math.max(0, seconds - 0.012))}:d=0.012,apad,atrim=end=${fixed(frames / fps)}[a${k}]`
    );
  });
  lines.push(`${parts.map((_, k) => `[v${k}][a${k}]`).join("")}concat=n=${n}:v=1:a=1[vc][aout]`);
  const zoom = item.zoom && item.zoom.scale > 1 ? item.zoom : null;
  let crop = "";
  if (zoom) {
    const w = 1 / zoom.scale;
    const inside = (centre: number) => Math.max(0, Math.min(1 - w, centre - w / 2));
    crop = `crop=${Math.floor((size.width * w) / 2) * 2}:${Math.floor((size.height * w) / 2) * 2}:${Math.round(size.width * inside(zoom.x))}:${Math.round(size.height * inside(zoom.y))},`;
  }
  const sameShape = Math.abs(size.width / size.height - width / height) < 0.01;
  const fit = sameShape
    ? `scale=${width}:${height}:flags=${SCALE_FLAGS}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${SCALE_FLAGS},pad=${width}:${height}:-1:-1`;
  lines.push(`[vc]${crop}${fit},setsar=1,${ass ? `${ass},` : ""}format=yuv420p[vout]`);
  return lines.join(";\n");
}
