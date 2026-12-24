/**
 * AI voiceover: turns typed dialogue into an MP3 in Nic's cloned voice via
 * ElevenLabs text-to-speech.
 *
 * House AI pattern: *Configured() gate, pure request builder, graceful
 * fallback (no key configured -> clear error, never a thrown exception).
 */

import { dataPath } from "@/lib/paths";
import { DEFAULT_VOICEOVER_MODEL, VOICEOVER_MODELS, type VoiceoverModelKey } from "./models";
import { spellOutNumbers } from "./numbers";

const ELEVENLABS_API_BASE = "https://api.elevenlabs.io/v1";

export function voiceoverDir() {
  return dataPath("voiceover");
}

export function voiceoverConfigured() {
  return Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID);
}

export type SpeechRequest = { url: string; init: { method: "POST"; headers: Record<string, string>; body: string } };

export function buildSpeechRequest(script: string, voiceId: string, apiKey: string, model: VoiceoverModelKey): SpeechRequest {
  return {
    url: `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", "xi-api-key": apiKey },
      body: JSON.stringify({
        text: spellOutNumbers(script),
        model_id: VOICEOVER_MODELS[model].id,
        voice_settings: { stability: 0.5, similarity_boost: 0.75 }
      })
    }
  };
}

/** Calls ElevenLabs text-to-speech and returns the raw MP3 bytes. Throws on failure, callers decide how to record the error. */
export async function synthesizeVoiceover(script: string, model: VoiceoverModelKey = DEFAULT_VOICEOVER_MODEL): Promise<Buffer> {
  const request = buildSpeechRequest(script, process.env.ELEVENLABS_VOICE_ID as string, process.env.ELEVENLABS_API_KEY as string, model);
  const response = await fetch(request.url, request.init);

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`ElevenLabs rejected the request (${response.status}): ${detail.slice(0, 200) || "no detail"}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export type CreditsRemaining = { used: number; limit: number; remaining: number };

export function parseSubscription(body: unknown): CreditsRemaining | null {
  if (!body || typeof body !== "object") return null;
  const { character_count: used, character_limit: limit } = body as Record<string, unknown>;
  if (typeof used !== "number" || typeof limit !== "number" || !Number.isFinite(used) || !Number.isFinite(limit)) return null;
  return { used, limit, remaining: Math.max(0, limit - used) };
}

/** Reads the plan's used and total credits. Returns null for any failure, including a key without permission to read the subscription. */
export async function readCreditsRemaining(): Promise<CreditsRemaining | null> {
  if (!voiceoverConfigured()) return null;
  try {
    const response = await fetch(`${ELEVENLABS_API_BASE}/user/subscription`, {
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY as string }
    });
    if (!response.ok) return null;
    return parseSubscription(await response.json());
  } catch {
    return null;
  }
}
