import { shortsAudioArgs, shortsAudioFilter, shortsVideoArgs } from "@/lib/clipping/audio";
import { clampCenterBlurZoom, DEFAULT_CENTER_BLUR_ZOOM } from "@/lib/clipping/centerBlur";
import {
  containScale,
  coverScale,
  evenPixels,
  masterAudioArgs,
  masterVideoArgs,
  resolveOutputFrame,
  scaleFilter,
  type OutputFrame
} from "@/lib/clipping/encode";
import { probeVideoStream, runFfmpeg } from "@/lib/clipping/ffmpeg";
import { DEFAULT_OUTPUT_QUALITY, type OutputQuality } from "@/lib/pipeline/outputQuality";
import {
  SPEAKER_STACK_LAYOUT,
  subjectFillChain,
  type ClipFraming,
  type FramingTarget
} from "@/lib/clipping/framing";
import { streamStackChain } from "@/lib/clipping/stream-stack";
import { DEFAULT_CLIP_LAYOUT, resolveClipLayout, withLayerSources, type LayoutLayer, type Rect } from "@/lib/clipping/layouts";
import type { ClipLayoutOverrides, ClipLayoutPreset } from "@/lib/clipping/types";
import { assFilter } from "@/lib/clipping/caption-fonts";

/** An auto-framing decision plus the geometry it was planned against. */
export type ClipFramingSpec = { framing: ClipFraming; target: FramingTarget };

/** Only set opaqueInput after inspecting the decoded input's codec/format. */
export type ReframeOptions = { opaqueInput?: boolean };

/**
 * H.264 has no alpha channel. Require every video stream to be H.264 because
 * FFmpeg's automatic stream selection can choose a different stream from the
 * first one listed. Unknown codecs/probe failures retain the original blur.
 */
export function isOpaqueReframeInput(stderr: string): boolean {
  const streams = stderr.split(/\r?\n/).filter((line) => /Stream #\d+:\d+.*: Video:/.test(line));
  return streams.length > 0 && streams.every((line) => /: Video:\s*h264(?:[\s,(]|$)/i.test(line));
}

const FRAME_W = 1080;
const FRAME_H = 1920;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function rectExpr(rect: Rect) {
  const x = clamp01(rect.x);
  const y = clamp01(rect.y);
  const w = Math.max(0.01, Math.min(1 - x, rect.w));
  const h = Math.max(0.01, Math.min(1 - y, rect.h));
  return {
    x: `iw*${x.toFixed(4)}`,
    y: `ih*${y.toFixed(4)}`,
    w: `iw*${w.toFixed(4)}`,
    h: `ih*${h.toFixed(4)}`
  };
}

function pixelRect(rect: Rect, frameW: number, frameH: number) {
  return {
    x: Math.round(frameW * clamp01(rect.x)),
    y: Math.round(frameH * clamp01(rect.y)),
    w: Math.max(2, Math.round(frameW * Math.max(0.01, Math.min(1, rect.w)))),
    h: Math.max(2, Math.round(frameH * Math.max(0.01, Math.min(1, rect.h))))
  };
}

function layerChain(layer: LayoutLayer, layerName: string, frameW: number, frameH: number) {
  const src = rectExpr(layer.source);
  const dest = pixelRect(layer.dest, frameW, frameH);
  const crop = `[0:v]crop=${src.w}:${src.h}:${src.x}:${src.y}`;
  // `contain` layers are NOT padded: they float centered inside their dest
  // rect so the blurred base shows through the letterbox instead of a box.
  const fitted =
    layer.fit === "contain"
      ? containScale(dest.w, dest.h)
      : `${coverScale(dest.w, dest.h)},crop=${dest.w}:${dest.h}`;

  return {
    // Center the (possibly smaller) fitted layer inside its dest rect.
    overlayX: `${dest.x}+(${dest.w}-w)/2`,
    overlayY: `${dest.y}+(${dest.h}-h)/2`,
    filter: `${crop},${fitted},setsar=1[${layerName}]`
  };
}

/**
 * Builds a reframe filter chain that crops the source to fill a target WxH.
 * A blurred, dimmed cover remains behind the crop for inputs that may carry
 * transparency. A proven opaque foreground covers every output pixel, so its
 * hidden background can skip blur and brightness work. Keep the background
 * scale/crop and overlay to preserve format negotiation, SAR and timestamps.
 *
 * `inLabel` is consumed and `outLabel` produced inside a filter_complex.
 */
export function reframeChain(
  inLabel: string,
  outLabel: string,
  w: number,
  h: number,
  scale = 1,
  offsetX = 0,
  offsetY = 0,
  options: ReframeOptions = {}
): string {
  const backgroundEffects = options.opaqueInput ? "" : ",boxblur=24:4,eq=brightness=-0.08";
  const cropScale = Math.max(1, scale);
  const sx = Math.max(-1, Math.min(1, offsetX));
  const sy = Math.max(-1, Math.min(1, offsetY));
  const cropX = `(iw-${w})/2+${sx.toFixed(4)}*(iw-${w})/2`;
  const cropY = `(ih-${h})/2+${sy.toFixed(4)}*(ih-${h})/2`;
  return (
    `[${inLabel}]split=2[__bg][__fg];` +
    `[__bg]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}${backgroundEffects}[__bgb];` +
    `[__fg]${coverScale(w, h)},${scaleFilter(`iw*${cropScale}`, `ih*${cropScale}`)},crop=${w}:${h}:x='${cropX}':y='${cropY}'[__fgs];` +
    `[__bgb][__fgs]overlay=0:0[${outLabel}]`
  );
}

/**
 * Like {@link reframeChain}, but the punch-in *animates* from no zoom (1x) up to
 * `targetScale` over the first `rampSec` seconds instead of starting already
 * fully zoomed. The ramp uses an ease-out cubic curve — fast then settling —
 * so the opening of the clip glides into the zoom the way the editor preview's
 * CSS transition does, rather than snapping at the very first frame.
 *
 * The animation runs through `zoompan`, which re-evaluates its zoom/x/y
 * expressions on every frame. It can NOT run through `crop`: crop's `w`/`h`
 * expressions are evaluated once at graph-config time, where the frame time
 * `t` is NaN — a time-driven crop size fails the whole render with
 * "Error when evaluating the expression". `it` is zoompan's input timestamp
 * in seconds; once `it >= rampSec` the window holds at `targetScale`.
 *
 * Frames are normalized to `fps` before the split so the blurred background
 * and the zoompan output (which re-stamps frames at `fps`) stay frame-locked
 * through the closing overlay.
 */
export function animatedReframeChain(
  inLabel: string,
  outLabel: string,
  w: number,
  h: number,
  targetScale = 1,
  offsetX = 0,
  offsetY = 0,
  rampSec = 0.5,
  fps = 30,
  options: ReframeOptions = {}
): string {
  const backgroundEffects = options.opaqueInput ? "" : ",boxblur=24:4,eq=brightness=-0.08";
  const target = Math.max(1, targetScale);
  const sx = Math.max(-1, Math.min(1, offsetX));
  const sy = Math.max(-1, Math.min(1, offsetY));
  const ramp = Math.max(0.05, rampSec);

  // No zoom requested: nothing to animate, fall back to the plain cover crop.
  if (target <= 1.001) {
    return reframeChain(inLabel, outLabel, w, h, 1, offsetX, offsetY, options);
  }

  // z(it): 1 -> target over `ramp` seconds on an ease-out cubic (1-(1-p)^3),
  // then held. Commas inside function calls are safe because each zoompan
  // option value is single-quoted below.
  const progress = `min(1,it/${ramp.toFixed(3)})`;
  const z = `1+${(target - 1).toFixed(4)}*(1-pow(1-${progress},3))`;
  // zoompan crops an (iw/zoom)x(ih/zoom) window then bilinear-scales it to
  // s=WxH. Feeding it a cover already sized to the max zoom means the crop
  // at target zoom is 1:1 with the output, so the punch-in never upscales.
  const srcW = evenPixels(w * target);
  const srcH = evenPixels(h * target);
  const x = `(iw-iw/zoom)/2*(1+${sx.toFixed(4)})`;
  const y = `(ih-ih/zoom)/2*(1+${sy.toFixed(4)})`;
  return (
    `[${inLabel}]fps=${fps},split=2[__bg][__fg];` +
    `[__bg]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}${backgroundEffects}[__bgb];` +
    `[__fg]${coverScale(srcW, srcH)},crop=${srcW}:${srcH},` +
      `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${w}x${h}:fps=${fps}[__fgs];` +
    `[__bgb][__fgs]overlay=0:0[${outLabel}]`
  );
}

/**
 * Publishes instant preview assets for a freshly cut section, before the slow
 * HD master render runs:
 * - a stream-copy remux with `+faststart` (no re-encode, sub-second) that the
 *   browser can start playing immediately, and
 * - a poster frame so players paint a real image instantly instead of black.
 *
 * The preview holds the exact same content the master will contain — the
 * master is a re-encode of this same section — so what the user previews is
 * what they get.
 */
export async function renderPreviewAssets(inputPath: string, previewPath: string, posterPath: string) {
  // `+faststart` is an MP4-muxer option; WebM sections are copied as-is.
  const isMp4 = previewPath.toLowerCase().endsWith(".mp4");
  await runFfmpeg(["-y", "-i", inputPath, "-c", "copy", ...(isMp4 ? ["-movflags", "+faststart"] : []), previewPath]);
  await runFfmpeg([
    "-y",
    "-ss",
    "0.4",
    "-i",
    inputPath,
    "-frames:v",
    "1",
    "-vf",
    "scale=640:-2",
    "-q:v",
    "4",
    posterPath
  ]);
}

/**
 * Renders the selected source range as a neutral master clip. The full
 * source frame is preserved with contain scaling so any later vertical,
 * square, or portrait crop can be made non-destructively from this file.
 *
 * The frame comes from the downloaded section rather than a fixed 1920x1080:
 * padding a 720p section out to 1080p and encoding it at CRF 17 spent three
 * times the bitrate to add nothing, and every crop taken from it afterwards
 * inherited the softness. A chosen output quality only ever caps this.
 */
export async function renderSourceClip(
  inputPath: string,
  outputPath: string,
  audioPresent: boolean,
  quality: OutputQuality = DEFAULT_OUTPUT_QUALITY
) {
  const probed = await probeVideoStream(inputPath).catch(() => null);
  const frame = resolveOutputFrame(
    { width: probed?.width ?? 0, height: probed?.height ?? 0, fps: probed?.fps ?? 0 },
    quality,
    "source"
  );
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-filter_complex",
    `[0:v]${containScale(frame.width, frame.height)},` +
      `pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2:color=0x050914,` +
      `setsar=1,fps=${frame.fps},format=yuv420p[vout]`,
    "-map",
    "[vout]",
    ...(audioPresent ? ["-map", "0:a?"] : []),
    ...masterVideoArgs(),
    ...(audioPresent ? masterAudioArgs() : ["-an"]),
    "-movflags",
    "+faststart",
    outputPath
  ]);
}

/**
 * Renders a 9:16 vertical clip (Shorts/Reels/TikTok) with the source centered
 * over a blurred, dimmed fill of itself so nothing is cropped away. The input
 * is already trimmed to the clip range, so the whole file is rendered.
 */
export async function renderVertical(inputPath: string, outputPath: string, audioPresent: boolean) {
  const frame = await verticalOutputFrame(inputPath);
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-filter_complex",
    // Downscale the blurred background before blurring (cheaper) and use a
    // lighter boxblur — visually equivalent to the old 24:4 but much faster.
    verticalCompositionChain(undefined, 1, frame),
    "-map", "[vc]",
    ...(audioPresent ? ["-map", "0:a?", "-af", shortsAudioFilter()] : []),
    "-r", String(frame.fps),
    ...shortsVideoArgs(),
    ...(audioPresent ? shortsAudioArgs() : ["-an"]),
    "-movflags",
    "+faststart",
    outputPath
  ]);
}

/** Escapes a filesystem path for use inside an ffmpeg filtergraph argument. */
function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

/**
 * The 9:16 composition for a clip: the speaker-framed one when the clip was
 * auto-framed, and the neutral centered-over-blur fill otherwise. Produces
 * `[vc]`.
 *
 * The centred copy is punched in by `zoom` (see `centerBlur.ts`) so the footage
 * is bigger than the blurred fill around it. The overflow is clipped by the
 * closing `overlay` — a foreground wider than the frame lands at a negative x —
 * so no `crop` is needed and a source that is already taller than 9:16 keeps
 * behaving exactly as it did.
 */
export function verticalCompositionChain(
  framing?: ClipFramingSpec,
  zoom: number = DEFAULT_CENTER_BLUR_ZOOM,
  frame: Pick<OutputFrame, "width" | "height"> = { width: FRAME_W, height: FRAME_H }
): string {
  const { width, height } = frame;
  if (framing?.framing.mode === "subject-fill") {
    return subjectFillChain(framing.framing, { ...framing.target, targetW: width, targetH: height }, "0:v", "vc");
  }
  if (framing?.framing.mode === "stream-stack") {
    return streamStackChain(framing.framing, { ...framing.target, targetW: width, targetH: height });
  }
  if (framing?.framing.mode === "speaker-stack") {
    return stackedLayoutChain(
      SPEAKER_STACK_LAYOUT,
      undefined,
      width,
      height,
      framing.framing.faceSource
    ).replace(/\[vout\]$/, "[vc]");
  }
  const z = clampCenterBlurZoom(zoom).toFixed(4);
  // The background is intentionally blurred. Keep its processing size bounded
  // even when the sharp foreground and caption canvas ship at 4K.
  const blurW = evenPixels(Math.min(540, width / 2));
  const blurH = evenPixels(Math.min(960, height / 2));
  return (
    "[0:v]split=2[bg][fg];" +
    `[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=12:2,eq=brightness=-0.08,scale=${width}:${height}[bgb];` +
    `[fg]${containScale(width, height)},${scaleFilter(`iw*${z}`, `ih*${z}`)}[fgs];` +
    "[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1[vc]"
  );
}

/** Source-sized delivery geometry, also used by the publisher's fallback. */
async function verticalOutputFrame(inputPath: string): Promise<OutputFrame> {
  const stream = await probeVideoStream(inputPath).catch(() => null);
  return resolveOutputFrame({
    width: stream?.width ?? 0,
    height: stream?.height ?? 0,
    fps: stream?.fps ?? 0
  }, DEFAULT_OUTPUT_QUALITY, "vertical");
}

/**
 * Renders the ready-to-post download clip the Clip Generator hands back by
 * default: a 9:16 vertical framed on the speaker when `framing` says one was
 * found, and centered over a blurred, dimmed fill of itself otherwise. An
 * optional burned-in ASS overlay carries the word-synced captions and the
 * title; pass null to render the composition alone.
 *
 * `startSec` drops that many seconds off the FRONT of the render so the short
 * opens on the first spoken word instead of the pause before it (see
 * `hook.ts`). The caller is responsible for shifting the ASS by the same
 * amount — `writeClipDownloadAss` does.
 *
 * Audio is mastered on the way out (`audio.ts`): a short that posts quieter
 * than the clip above it in the feed is the loudest amateur tell there is.
 */
export async function renderCaptionedVertical(
  inputPath: string,
  outputPath: string,
  assPath: string | null,
  audioPresent: boolean,
  framing?: ClipFramingSpec,
  zoom: number = DEFAULT_CENTER_BLUR_ZOOM,
  startSec: number = 0,
  outputFrame?: OutputFrame
) {
  const frame = outputFrame ?? (await verticalOutputFrame(inputPath));
  const composition = verticalCompositionChain(framing, zoom, frame);
  const filter = assPath
    ? `${composition};[vc]${assFilter(assPath, escapeFilterPath)}[vout]`
    : `${composition};[vc]null[vout]`;
  // `-ss` BEFORE `-i` so the decoder skips the removed head instead of
  // decoding and discarding it, and so the output timeline starts at zero —
  // which is what lets the burned ASS keep clip-local times (shifted by the
  // same amount) rather than needing an offset of its own.
  const seek = startSec > 0 ? ["-ss", startSec.toFixed(3)] : [];
  await runFfmpeg([
    "-y",
    ...seek,
    "-i",
    inputPath,
    "-filter_complex",
    filter,
    "-map",
    "[vout]",
    ...(audioPresent ? ["-map", "0:a?", "-af", shortsAudioFilter()] : []),
    "-r", String(frame.fps),
    ...shortsVideoArgs(),
    ...(audioPresent ? shortsAudioArgs() : ["-an"]),
    "-movflags",
    "+faststart",
    outputPath
  ]);
}

export function stackedLayoutChain(
  layout: ClipLayoutPreset,
  layoutOverrides?: ClipLayoutOverrides,
  frameW: number = FRAME_W,
  frameH: number = FRAME_H,
  faceSource?: Rect,
  screenSource?: Rect
): string {
  const definition = withLayerSources(resolveClipLayout(layout, layoutOverrides), {
    face: faceSource,
    screen: screenSource
  });
  const blurW = Math.max(2, Math.round(frameW / 2));
  const blurH = Math.max(2, Math.round(frameH / 2));
  if (definition.layers.length === 0) {
    return (
      "[0:v]split=2[bg][fg];" +
      `[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=12:2,eq=brightness=-0.08,scale=${frameW}:${frameH}[bgb];` +
      `[fg]${scaleFilter(frameW, -2)}[fgs];` +
      "[bgb][fgs]overlay=(W-w)/2:(H-h)/2[vout]"
    );
  }

  const parts: string[] = [
    `[0:v]split=${definition.layers.length + 1}[base0]` +
      definition.layers.map((_, index) => `[in${index}]`).join(""),
    `[base0]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=12:2,eq=brightness=-0.12,scale=${frameW}:${frameH},format=yuv420p[base]`
  ];
  let last = "base";
  definition.layers.forEach((layer, index) => {
    const layerName = `ly${index}`;
    const next = `mix${index}`;
    const { overlayX, overlayY, filter } = layerChain(layer, layerName, frameW, frameH);
    parts.push(filter.replace("[0:v]", `[in${index}]`));
    parts.push(`[${last}][${layerName}]overlay=${overlayX}:${overlayY}:format=auto[${next}]`);
    last = next;
  });
  parts.push(`[${last}]format=yuv420p[vout]`);
  return parts.join(";");
}

export async function renderClipLayout(
  inputPath: string,
  outputPath: string,
  audioPresent: boolean,
  layout: ClipLayoutPreset = DEFAULT_CLIP_LAYOUT,
  layoutOverrides?: ClipLayoutOverrides
) {
  if (layout === "center" && !layoutOverrides?.center) {
    await renderVertical(inputPath, outputPath, audioPresent);
    return;
  }

  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-filter_complex",
    stackedLayoutChain(layout, layoutOverrides),
    "-map",
    "[vout]",
    ...(audioPresent ? ["-map", "0:a?", "-af", shortsAudioFilter()] : []),
    ...shortsVideoArgs(),
    ...(audioPresent ? shortsAudioArgs() : ["-an"]),
    "-movflags",
    "+faststart",
    outputPath
  ]);
}
