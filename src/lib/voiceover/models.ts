import { spellOutNumbers } from "./numbers";

export const VOICEOVER_MODELS = {
  quality: { id: "eleven_multilingual_v2", label: "Best quality", creditsPerCharacter: 1 },
  fast: { id: "eleven_flash_v2_5", label: "Fast and half the credits", creditsPerCharacter: 0.5 }
} as const;

export type VoiceoverModelKey = keyof typeof VOICEOVER_MODELS;

export const DEFAULT_VOICEOVER_MODEL: VoiceoverModelKey = "quality";

export function parseVoiceoverModel(value: unknown): VoiceoverModelKey {
  return value === "fast" || value === "quality" ? value : DEFAULT_VOICEOVER_MODEL;
}

export function estimateCredits(script: string, model: VoiceoverModelKey): number {
  const spoken = spellOutNumbers(script.trim());
  return Math.ceil(spoken.length * VOICEOVER_MODELS[model].creditsPerCharacter);
}
