import { describe, expect, it } from "vitest";
import { paidLabelProblem } from "@/lib/publisher/paidPartnership";

describe("paidLabelProblem", () => {
  it("allows YouTube and Instagram, and anything when the post is not sponsored", () => {
    expect(paidLabelProblem(true, ["youtube", "instagram"])).toBeNull();
    expect(paidLabelProblem(undefined, ["facebook", "tiktok"])).toBeNull();
  });

  it("refuses the platforms whose label this app cannot set", () => {
    expect(paidLabelProblem(true, ["youtube", "facebook", "tiktok"])).toMatch(/Facebook or TikTok/);
  });
});
