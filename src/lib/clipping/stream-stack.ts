import type { FaceTrack } from "@/lib/clipping/face";
import type { ClipFraming, FramingTarget } from "@/lib/clipping/framing";
import type { Rect } from "@/lib/clipping/layouts";

/**
 * The vertical layout for Nic's own OBS screen scenes: his camera on top, the
 * screen underneath with the live chat column left off, and an empty band in
 * between that the title and captions sit in, so words never cover the chat, the
 * screen or his face.
 */

/** Where OBS puts the camera in every 1920x1080 screen scene. */
export const OBS_CAMERA: Rect = { x: 1376 / 1920, y: 0, w: 544 / 1920, h: 306 / 1080 };
const OBS_SCREEN: Rect = { x: 0, y: 0, w: 1376 / 1920, h: 1 };
const BAND_COLOR = "0x0B0C12";
/** Shares of a 1080x1920 frame. */
const CAMERA_H = 680 / 1920;
const SCREEN_TOP = 1072 / 1920;
export const STREAM_STACK_TITLE_TOP = 0.462;
export const STREAM_STACK_CAPTION_Y = 0.506;
const INSIDE_SHARE = 0.8;
/** A face taller than this share of the frame is a full camera shot that happens to sit top right. */
const MAX_FACE_H = 0.2;

export function planStreamStack(track: FaceTrack | null, target: FramingTarget): ClipFraming | null {
  if (!track?.samples.length || track.h > MAX_FACE_H) return null;
  if (Math.abs(target.sourceW / target.sourceH - 16 / 9) > 0.02) return null;
  const inside = track.samples.filter(
    ({ cx, cy }) => cx > OBS_CAMERA.x && cx < OBS_CAMERA.x + OBS_CAMERA.w && cy > OBS_CAMERA.y && cy < OBS_CAMERA.y + OBS_CAMERA.h
  );
  if (inside.length < track.samples.length * INSIDE_SHARE) return null;
  const w = (OBS_CAMERA.h * target.sourceH * target.targetW) / (CAMERA_H * target.targetH) / target.sourceW;
  const x = Math.min(OBS_CAMERA.x + OBS_CAMERA.w - w, Math.max(OBS_CAMERA.x, track.cx - w / 2));
  return {
    mode: "stream-stack",
    faceSource: { x, y: OBS_CAMERA.y, w, h: OBS_CAMERA.h },
    confidence: Number(track.presence.toFixed(3)),
    reason: "Camera on top, screen underneath without the chat, words in the band between."
  };
}

export function streamStackChain(framing: ClipFraming, target: FramingTarget, inLabel = "0:v", outLabel = "vc"): string {
  const { sourceW, sourceH, targetW, targetH } = target;
  const even = (value: number) => Math.round(value / 2) * 2;
  const crop = (rect: Rect) => `crop=${even(rect.w * sourceW)}:${even(rect.h * sourceH)}:${even(rect.x * sourceW)}:${Math.round(rect.y * sourceH)}`;
  const screenTop = even(SCREEN_TOP * targetH);
  return (
    `[${inLabel}]split=2[cam][scr];` +
    `[cam]${crop(framing.faceSource ?? OBS_CAMERA)},scale=${targetW}:${even(CAMERA_H * targetH)}:flags=lanczos,pad=${targetW}:${targetH}:0:0:color=${BAND_COLOR}[top];` +
    `[scr]${crop(OBS_SCREEN)},scale=${targetW}:${targetH - screenTop}:flags=lanczos[low];` +
    `[top][low]overlay=0:${screenTop},setsar=1[${outLabel}]`
  );
}
