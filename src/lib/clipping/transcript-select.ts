import { aiConfigured, runAi } from "@/lib/ai";
import { clampClipCount, TARGET_CLIP_COUNT } from "@/lib/clipping/analysis";
import { clipLengthBounds, type ClipLengthBounds } from "@/lib/clipping/clip-length";
import { CLIP_WRITER } from "@/lib/clipping/clip-writer";
import { findMoments, FINDER_MIN_SEC, type Loudness } from "@/lib/clipping/moment-finder";
import { readTitleLessons, titleLessonsBlock } from "@/lib/clipping/channel-lessons";
import { resolveThoughtEnd } from "@/lib/clipping/thought-end";
import type { CaptionSegment } from "@/types/domain";
import type { ClipCandidate, ClipScoreBreakdown } from "@/lib/clipping/types";

/**
 * Transcript-driven moment selection. Instead of guessing the best moments from
 * audio loudness (which biases toward whatever is loud, and historically toward
 * the start of the stream), this reads the FULL transcript end-to-end and asks
 * Claude to pick the strongest self-contained moments from anywhere in the VOD.
 *
 * Degrades gracefully: returns null when there is no transcript or no API key,
 * so the caller can fall back to the offline energy analysis.
 */

// A clip may run this many seconds past its proposed end so the speaker can
// finish the sentence they are in — a slightly longer clip that concludes the
// thought beats a shorter one that cuts off mid-sentence.
const END_EXTENSION_SEC = 10;
// And when no conclusion exists ahead, pull back at most this far to the
// previous completed thought instead of ending mid-sentence.
const END_TRIM_SEC = 6;
// Keep the timeline we send to the model bounded regardless of stream length so
// even a multi-hour VOD is covered end-to-end (we just coarsen the granularity).
const MAX_TIMELINE_LINES = 1500;

export function transcriptSelectionConfigured() {
  return aiConfigured();
}

function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hh > 0 ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

/**
 * Renders the whole transcript as compact `[mm:ss] text` lines. Segments are
 * merged into fixed-size time buckets so the entire stream fits within a bounded
 * line budget — the model always sees the beginning, middle, and end.
 */
export function buildTimeline(segments: CaptionSegment[], durationSec: number): string {
  const span = Math.max(durationSec, segments[segments.length - 1]?.end ?? 0, 1);
  const bucketSec = Math.max(6, Math.ceil(span / MAX_TIMELINE_LINES));
  const buckets = new Map<number, { time: number; text: string[] }>();
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    const key = Math.floor(seg.start / bucketSec);
    const bucket = buckets.get(key) ?? { time: key * bucketSec, text: [] };
    bucket.text.push(text);
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .sort((a, b) => a.time - b.time)
    .map((b) => `[${clock(b.time)}] ${b.text.join(" ")}`)
    .join("\n");
}

type RawClip = {
  start?: number;
  end?: number;
  title?: string;
  reason?: string;
  hook?: number;
  pacing?: number;
  standalone?: number;
  intensity?: number;
  product?: number;
};

/** Pulls the JSON array out of the model's reply, tolerating fences / prose. */
function parseClips(text: string): RawClip[] {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return Array.isArray(parsed) ? (parsed as RawClip[]) : [];
  } catch {
    return [];
  }
}

/** Snaps a target time to the nearest caption boundary within `maxDrift` seconds. */
function snap(target: number, boundaries: number[], maxDrift: number): number {
  let best = target;
  let bestDist = maxDrift;
  for (const b of boundaries) {
    const dist = Math.abs(b - target);
    if (dist < bestDist) {
      best = b;
      bestDist = dist;
    }
  }
  return best;
}

function toCandidate(
  raw: RawClip,
  index: number,
  durationSec: number,
  segments: CaptionSegment[],
  starts: number[],
  bounds: ClipLengthBounds
): ClipCandidate | null {
  let start = Number(raw.start);
  let end = Number(raw.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  start = clamp(start, 0, durationSec);
  end = clamp(end, 0, durationSec);
  if (end <= start) return null;

  // Snap the start to a caption boundary so the clip doesn't open mid-word.
  start = snap(start, starts, 3);
  // The end gets stricter treatment than "nearest caption boundary": caption
  // segments routinely break mid-sentence, so the end must land where a
  // thought actually concludes. Prefer running a few seconds longer to let
  // the speaker finish; trim back to the previous completed thought only when
  // nothing concludes ahead.
  const minEnd = Math.min(start + bounds.min, durationSec);
  const resolved = resolveThoughtEnd(segments, Math.max(end, minEnd), {
    minEnd,
    maxEnd: Math.min(durationSec, start + bounds.max),
    maxExtension: END_EXTENSION_SEC,
    maxTrim: END_TRIM_SEC
  });
  end = resolved.end;
  if (end - start < Math.min(bounds.min, durationSec)) return null;

  const product = Number(raw.product);
  const breakdown: ClipScoreBreakdown = {
    hook: Math.round(clamp(Number(raw.hook ?? 70), 0, 100)),
    pacing: Math.round(clamp(Number(raw.pacing ?? 70), 0, 100)),
    standalone: Math.round(clamp(Number(raw.standalone ?? 70), 0, 100)),
    intensity: Math.round(clamp(Number(raw.intensity ?? 70), 0, 100)),
    ...(Number.isFinite(product) ? { product: Math.round(clamp(product, 0, 100)) } : {})
  };
  const score = transcriptClipScore(breakdown);
  const title = raw.title?.trim();
  const reason = raw.reason?.trim() || "Selected from the transcript as a strong standalone moment.";

  return {
    id: `clip-${index + 1}`,
    start: round1(start),
    end: round1(end),
    score,
    breakdown,
    rationale: title ? `"${title}" - ${reason}` : reason,
    // Seed title — the dedicated viral-title pass (titles.ts) overwrites this,
    // but it keeps a real title on the clip if that pass is unavailable.
    title: title || undefined
  };
}

/**
 * The clip's overall score. On-screen CoLateral action is a small bonus on top
 * of the speech-based score, worth up to PRODUCT_BONUS points: a tiebreak
 * between equally good moments, never a reason to pick a weaker one.
 */
export const PRODUCT_BONUS = 8;

export function transcriptClipScore(breakdown: ClipScoreBreakdown): number {
  const base =
    breakdown.hook * 0.28 + breakdown.intensity * 0.24 + breakdown.pacing * 0.33 + breakdown.standalone * 0.15;
  return Math.round(Math.min(100, base + ((breakdown.product ?? 0) / 100) * PRODUCT_BONUS));
}

export const SPECIFIC_MOMENT_RULE =
  "- SKIP general musing: motivation, life advice, why he streams, how the stream is going, thanking chat. Every one of those has flopped on this channel. A clip must be about ONE specific thing a stranger would stop for: a tool or model and what it did, a price or limit change, a number, a challenge, a game moment, a build that works or breaks on screen, a strong opinion on a named thing.";

export const HOOK_START_RULE =
  "- START each clip on its hook: the first sentence must be the claim, question, number or reveal itself, not the setup before it (\"so\", \"okay\", \"anyway\", greetings, reading chat). If the best line comes a few seconds in, start there.";

export const PRODUCT_MOMENT_RULE =
  "- When two moments are otherwise equal, prefer the one where CoLateral is visibly doing something on screen: an agent finishing a task, a card filling in, a tool being built or run. The transcript cannot show the screen, so look for the speaker narrating or reacting to it (\"it's done\", \"look, it's filling in\", \"watch this build\"). Start such a clip no more than 3 seconds before that moment so it opens on the product working, not on setup talk.";

/**
 * Reads the entire transcript and returns the best moments from across the whole
 * stream. Returns null when transcript selection is unavailable so the pipeline
 * can fall back to energy analysis.
 */
export async function selectByTranscript(
  segments: CaptionSegment[],
  durationSec: number,
  topic?: string,
  targetCount: number = TARGET_CLIP_COUNT,
  bounds: ClipLengthBounds = clipLengthBounds(),
  loudness?: Loudness[]
): Promise<ClipCandidate[] | null> {
  if (!transcriptSelectionConfigured()) return null;
  if (!segments || segments.length === 0) return null;

  const target = clampClipCount(targetCount);
  if (durationSec >= FINDER_MIN_SEC) {
    const found = await findMoments(segments, { topic, count: target, bounds, loudness }).catch(() => null);
    if (found?.clips.length) return found.clips;
  }

  const timeline = buildTimeline(segments, durationSec);
  if (!timeline.trim()) return null;
  const lessons = await readTitleLessons();

  const topicLine = topic?.trim()
    ? `The creator wants clips focused on: ${topic.trim()}. Prefer moments relevant to that, but still pick the strongest moments overall.`
    : "There is no specific topic — pick the strongest moments overall.";

  const userPrompt = `Below is the FULL timestamped transcript of a ${clock(durationSec)} stream. Each line is "[mm:ss] text" (timestamps may be h:mm:ss for long streams).

Read the ENTIRE transcript, beginning to end, and choose exactly ${target} best moments to cut into short-form clips.

Rules:
- Choose moments from ACROSS THE WHOLE STREAM - do not cluster them all near the start. Spread them over the full timeline.
- Each clip must be a self-contained thought that makes sense without surrounding context.
- THE ENDING IS CRITICAL: before finalizing each clip, re-read the transcript around your chosen "end" time and check what the speaker is saying right there. The clip must end where the thought CONCLUDES — the end of the sentence that completes the point, story, or punchline. Never end while the speaker is mid-sentence, and never end right after they have started a NEW sentence or point that the clip won't finish. If the thought concludes a few seconds after your ideal end, extend the end to include it — a slightly longer clip that lands the conclusion is always better than one that cuts off.
- Each clip should be between ${bounds.min} and ${bounds.preferredMax} seconds long. You may exceed ${bounds.preferredMax} seconds when needed to let a thought conclude, or when the moment is one continuous thought that would be ruined by cutting it shorter - but never exceed ${bounds.max} seconds.
- Favour strong hooks, emotional or surprising payoffs, hot takes, stories, and quotable lines.
${SPECIFIC_MOMENT_RULE}
${HOOK_START_RULE}
${PRODUCT_MOMENT_RULE}
- Prefer variety: mix strong openings, tactical explanations, funny reactions, disagreement, turning points, and clean story payoffs when the transcript supports them.
- Avoid picking multiple moments that make the same point unless the later one has a clearly better hook or payoff.
- ${topicLine}

${titleLessonsBlock(lessons)}
Pick moments like the ones that got watched, never like the ones that flopped.

Return ONLY a JSON array (no prose) of objects with these fields:
- "start": clip start in seconds (number)
- "end": clip end in seconds (number)
- "title": a short, viral, curiosity-driven title for the clip in Title Case — a complete phrase, never a raw transcript fragment (string)
- "reason": one sentence on why this moment makes a great clip (string)
- "hook": 0-100, how strong the opening line is as a scroll-stopping hook
- "pacing": 0-100, word density and how much useful speech is packed into the moment
- "standalone": 0-100, how well it stands on its own without context
- "intensity": 0-100, the strength of the emotional or informational payoff
- "product": 0-100, how clearly CoLateral is visibly doing something on screen within the clip's first 3 seconds (0 when it is not on screen)

TRANSCRIPT:
${timeline}`;

  try {
    const result = await runAi({
      ...CLIP_WRITER,
      // Each clip is ~120 tokens of JSON (start/end/title/reason/scores); scale
      // the budget with the requested count so a large batch isn't truncated.
      maxTokens: Math.max(3200, target * 140),
      system:
        "You are an expert short-form video editor who finds the most viral, self-contained moments inside long livestream transcripts. You always return strict JSON.",
      messages: [{ role: "user", content: userPrompt }]
    });

    if (!result || result.refused) return null;
    const text = result.text;

    const starts = segments.map((s) => s.start);
    const candidates = parseClips(text)
      .map((raw, index) => toCandidate(raw, index, durationSec, segments, starts, bounds))
      .filter((c): c is ClipCandidate => c !== null);

    if (candidates.length === 0) return null;

    // Keep the strongest first and re-id so the UI numbering matches the order.
    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, target).map((c, i) => ({ ...c, id: `clip-${i + 1}` }));
  } catch {
    return null;
  }
}
