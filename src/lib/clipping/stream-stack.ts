import type { FaceTrack } from "@/lib/clipping/face";
import type { ClipFraming, FramingTarget } from "@/lib/clipping/framing";
import type { Rect } from "@/lib/clipping/layouts";

/**
 * The vertical layout for Nic's own OBS screen scenes: his camera on top, the
 * screen underneath with the live chat column left off, and an empty band in
 * between that the title and captions sit in, so words never cover the chat, the
 * screen or his face.
 */

/** The camera picture inside its frame, measured on the 2026-12-16 stream (1920x1080). */
export const OBS_CAMERA: Rect = { x: 1402 / 1920, y: 2 / 1080, w: 516 / 1920, h: 355 / 1080 };
/** Left of the chat, below the subscriber goal, above the Windows taskbar. */
const OBS_SCREEN: Rect = { x: 0, y: 126 / 1080, w: 1372 / 1920, h: 924 / 1080 };
const BAND_COLOR = "0x0B0C12";
/** Shares of a 1080x1920 frame. */
const CAMERA_H = 744 / 1920;
export const STREAM_STACK_SCREEN_TOP = 1136 / 1920;
const SCREEN_H = 728 / 1920;
export const STREAM_STACK_TITLE_TOP = 0.485;
export const STREAM_STACK_CAPTION_Y = 0.534;
const INSIDE_SHARE = 0.8;
/** Taller than the camera picture itself means a full camera shot, not the corner. */
const MAX_FACE_H = 0.33;

export function planStreamStack(track: FaceTrack | null, target: FramingTarget): ClipFraming | null {
  if (!track?.samples.length || track.h > MAX_FACE_H) return null;
  if (Math.abs(target.sourceW / target.sourceH - 16 / 9) > 0.02) return null;
  const inside = track.samples.filter(
    ({ cx, cy }) => cx > OBS_CAMERA.x && cx < OBS_CAMERA.x + OBS_CAMERA.w && cy > OBS_CAMERA.y && cy < OBS_CAMERA.y + OBS_CAMERA.h
  );
  if (inside.length < track.samples.length * INSIDE_SHARE) return null;
  return {
    mode: "stream-stack",
    faceSource: OBS_CAMERA,
    confidence: Number(track.presence.toFixed(3)),
    reason: "Camera on top, screen underneath without the chat, words in the band between."
  };
}

export function streamStackChain(framing: ClipFraming, target: FramingTarget, inLabel = "0:v", outLabel = "vc"): string {
  const { sourceW, sourceH, targetW, targetH } = target;
  const even = (value: number) => Math.round(value / 2) * 2;
  const crop = (rect: Rect) => `crop=${even(rect.w * sourceW)}:${even(rect.h * sourceH)}:${even(rect.x * sourceW)}:${Math.round(rect.y * sourceH)}`;
  const screenTop = even(STREAM_STACK_SCREEN_TOP * targetH);
  return (
    `[${inLabel}]split=2[cam][scr];` +
    `[cam]${crop(framing.faceSource ?? OBS_CAMERA)},scale=${targetW}:${even(CAMERA_H * targetH)}:flags=lanczos,pad=${targetW}:${targetH}:0:0:color=${BAND_COLOR}[top];` +
    `[scr]${crop(OBS_SCREEN)},scale=${targetW}:${even(SCREEN_H * targetH)}:flags=lanczos[low];` +
    `[top][low]overlay=0:${screenTop},setsar=1[${outLabel}]`
  );
}
