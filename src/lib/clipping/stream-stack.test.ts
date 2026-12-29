import { describe, expect, it } from "vitest";
import type { FaceTrack } from "./face";
import { framingCaptionSpot, framingVideoTopFrac } from "./framing";
import { OBS_CAMERA, planStreamStack, streamStackChain } from "./stream-stack";

const target = { sourceW: 1920, sourceH: 1080, targetW: 1080, targetH: 1920 };
const track = (cx: number, cy: number, h = 0.12): FaceTrack => ({
  samples: [0, 1, 2, 3].map((t) => ({ t, cx, cy, w: 0.05, h })),
  presence: 1, w: 0.05, h, cx, cy
});

describe("camera over screen", () => {
  it("is used when the face sits in the OBS camera corner", () => {
    const framing = planStreamStack(track(0.86, 0.14), target);
    expect(framing?.mode).toBe("stream-stack");
    const camera = framing!.faceSource!;
    expect(camera.x).toBeGreaterThanOrEqual(OBS_CAMERA.x);
    expect(camera.x + camera.w).toBeLessThanOrEqual(OBS_CAMERA.x + OBS_CAMERA.w + 1e-9);
    expect((camera.w * 1920) / (camera.h * 1080)).toBeCloseTo(1080 / 680, 2);
  });

  it("leaves a full camera shot and a face on the screen alone", () => {
    expect(planStreamStack(track(0.8, 0.2, 0.4), target)).toBeNull();
    expect(planStreamStack(track(0.4, 0.5), target)).toBeNull();
    expect(planStreamStack(null, target)).toBeNull();
  });

  it("leaves the chat column out and keeps the words in the empty band", () => {
    const framing = planStreamStack(track(0.86, 0.14), target)!;
    const chain = streamStackChain(framing, target);
    expect(chain).toContain("crop=1376:1080:0:0,scale=1080:848");
    expect(chain).toContain("overlay=0:1072");
    expect(framingVideoTopFrac(framing, target) * 1920).toBeLessThan(1072);
    expect(framingCaptionSpot(framing).offsetY! * 1920).toBeLessThan(1072 - 80);
    expect(framingCaptionSpot({ mode: "center-blur", confidence: 0, reason: "" })).toEqual({});
  });
});
