import { describe, expect, it } from "vitest";
import { estimateCredits, parseVoiceoverModel, VOICEOVER_MODELS } from "./models";

describe("voiceover models", () => {
  it("defaults to best quality", () => {
    expect(parseVoiceoverModel(undefined)).toBe("quality");
    expect(parseVoiceoverModel("nonsense")).toBe("quality");
    expect(parseVoiceoverModel("fast")).toBe("fast");
    expect(VOICEOVER_MODELS.quality.id).toBe("eleven_multilingual_v2");
    expect(VOICEOVER_MODELS.fast.id).toBe("eleven_flash_v2_5");
  });
  it("estimates credits from characters times the model rate", () => {
    expect(estimateCredits("Hello there", "quality")).toBe(11);
    expect(estimateCredits("Hello there", "fast")).toBe(6);
    expect(estimateCredits("   ", "quality")).toBe(0);
  });
  it("counts the spelled out text, which is what is billed", () => {
    expect(estimateCredits("4.7", "quality")).toBe("four point seven".length);
  });
});
