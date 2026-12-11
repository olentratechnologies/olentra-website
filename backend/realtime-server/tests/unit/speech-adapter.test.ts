import { expect, test } from "bun:test";
import { createElevenLabs, SpeechError } from "../../src/modules/assistant/speech-adapter";

test("ElevenLabs is called with the key in a header, the voice in the path and the model in the body", async () => {
  const seen: any[] = [];
  const fetchImpl = (async (url: string, init: any) => { seen.push({ url, init }); return new Response(new Uint8Array([7, 8]), { status: 200 }); }) as any;
  const speech = createElevenLabs({ apiKey: "test-key", fetchImpl });
  expect(await speech.speak({ text: "Hello", voiceId: "ufIE5LzEQaxC6o6nZyLw", model: "eleven_flash_v2_5" })).toEqual(new Uint8Array([7, 8]));
  expect(seen[0].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/ufIE5LzEQaxC6o6nZyLw?output_format=mp3_44100_64");
  expect(seen[0].init.method).toBe("POST");
  expect(seen[0].init.headers).toMatchObject({ "xi-api-key": "test-key", accept: "audio/mpeg" });
  expect(JSON.parse(seen[0].init.body)).toEqual({ text: "Hello", model_id: "eleven_flash_v2_5" });
});

test("ElevenLabs errors become plain messages that never contain the key", async () => {
  const failing = (status: number) => createElevenLabs({ apiKey: "secret-key", fetchImpl: (async () => new Response("{\"detail\":\"nope\"}", { status })) as any });
  for (const [status, words] of [[401, "rejected the key"], [429, "busy or out of credits"], [400, "refused the request (400)"]] as const) {
    const error = await failing(status).speak({ text: "Hi", voiceId: "ufIE5LzEQaxC6o6nZyLw", model: "eleven_flash_v2_5" }).catch(e => e);
    expect(error).toBeInstanceOf(SpeechError);
    expect(error.message).toContain(words);
    expect(error.message).not.toContain("secret-key");
  }
  await expect(failing(200).speak({ text: "Hi", voiceId: "../../evil", model: "x" })).rejects.toBeInstanceOf(SpeechError);
  const down = createElevenLabs({ apiKey: "k", fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as any });
  expect((await down.speak({ text: "Hi", voiceId: "ufIE5LzEQaxC6o6nZyLw", model: "m" }).catch(e => e)).message).toBe("The voice service couldn't be reached.");
});
