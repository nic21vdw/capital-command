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
    expect(framing?.faceSource).toEqual(OBS_CAMERA);
  });

  it("leaves a full camera shot and a face on the screen alone", () => {
    expect(planStreamStack(track(0.8, 0.2, 0.4), target)).toBeNull();
    expect(planStreamStack(track(0.4, 0.5), target)).toBeNull();
    expect(planStreamStack(null, target)).toBeNull();
  });

  it("leaves the chat column out and keeps the words in the empty band", () => {
    const framing = planStreamStack(track(0.86, 0.14), target)!;
    const chain = streamStackChain(framing, target);
    expect(chain).toContain("crop=1372:924:0:126,scale=1080:728");
    expect(chain).toContain("overlay=0:1136");
    expect(framingVideoTopFrac(framing, target) * 1920).toBeLessThan(1136);
    expect(framingCaptionSpot(framing).offsetY! * 1920).toBeLessThan(1136 - 95);
    expect(framingCaptionSpot({ mode: "center-blur", confidence: 0, reason: "" })).toEqual({});
  });
});
