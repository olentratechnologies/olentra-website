/**
 * Read-aloud voices from a speech provider (ElevenLabs). Runs only on the server: the API key
 * (ELEVENLABS_API_KEY) never reaches a browser. The portal falls back to the browser's own voices
 * when no provider is set up.
 */
export type SpeechAdapter = {
  provider: string;
  /** MP3 audio for the text, in the given voice and model. */
  speak(input: { text: string; voiceId: string; model: string; signal?: AbortSignal }): Promise<Uint8Array>;
};

export class SpeechError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

/** Voices offered in Settings → Assistant. Library voices need a paid ElevenLabs plan; any other 20-character voice id can be entered too. */
export const SPEECH_VOICES = [
  { id: "zmh5xhBvMzqR4ZlXgcgL", name: "Monika Sogam", note: "Indian English, calm and confident" },
  { id: "WTnybLRChAQj0OBHYZg4", name: "Avani", note: "Indian English, soft and warm" },
  { id: "O9JAdqHcVbTPSlKPKCKh", name: "Kanika", note: "Indian English, polished and sharp" },
  { id: "ufIE5LzEQaxC6o6nZyLw", name: "Veda Sky", note: "American English, bubbly and conversational" },
  { id: "JddqVF50ZSIR7SRbJE6u", name: "Valeria", note: "American English, casual and chatty" },
  // ElevenLabs' own voices: these also work on a free ElevenLabs plan (library voices above need a paid plan).
  { id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura", note: "American English, enthusiastic and sassy (works on the free plan)" },
  { id: "cgSgspJ2msm6clMCkdW9", name: "Jessica", note: "American English, bright and playful (works on the free plan)" },
  { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", note: "American English, warm and confident (works on the free plan)" },
] as const;

/** ElevenLabs models: Flash is the fastest and cheapest; v3 is the most expressive. */
export const SPEECH_MODELS = ["eleven_flash_v2_5", "eleven_multilingual_v2", "eleven_v3"] as const;
export const isVoiceId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9]{20}$/.test(value);

export function createElevenLabs({ apiKey, fetchImpl = fetch, baseUrl = "https://api.elevenlabs.io", timeoutMs = 20_000 }: {
  apiKey: string; fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number;
}): SpeechAdapter {
  return {
    provider: "elevenlabs",
    async speak({ text, voiceId, model, signal }) {
      if (!isVoiceId(voiceId)) throw new SpeechError("That voice isn't set up correctly.");
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(`${baseUrl}/v1/text-to-speech/${voiceId}?output_format=mp3_44100_64`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: model }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }).catch(error => { throw new SpeechError(error?.name === "TimeoutError" ? "The voice service took too long." : "The voice service couldn't be reached."); });
      if (!response.ok) {
        // The body explains the problem (e.g. a voice the plan can't use); it never contains the key.
        const detail = await response.text().catch(() => "");
        throw new SpeechError(response.status === 401 ? "The voice service rejected the key." : response.status === 429 ? "The voice service is busy or out of credits." : `The voice service refused the request (${response.status}). ${detail.slice(0, 200)}`, response.status);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
