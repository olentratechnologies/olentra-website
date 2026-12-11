"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { pickVoice, plainText, speechChunks } from "@/lib/intern/assistant-ui.mjs";

const RATE_KEY = "olentra.assistant.speechRate.v1";
export const RATES = [1, 1.25, 1.5, 0.75];

/**
 * Read aloud. With a provider's voice (`cloud`), the server returns MP3 audio for the answer and it
 * plays here; anything that goes wrong falls back to the browser's own voices (speechSynthesis),
 * which are free and keep the text on the device. One answer at a time; reading stops when the
 * panel closes, a new question is asked, or the tab is hidden.
 */
export function useReadAloud({ cloud = false, fetchAudio = null } = {}) {
  const synthesis = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const canPlayAudio = typeof window !== "undefined" && typeof window.Audio === "function";
  const supported = synthesis || (cloud && canPlayAudio && Boolean(fetchAudio));
  const [state, setState] = useState({ id: null, paused: false, loading: false });
  const [rate, setRateState] = useState(1);
  const queue = useRef([]), token = useRef(0), voice = useRef(null), audio = useRef(null), audioUrl = useRef(null);

  useEffect(() => {
    try { const saved = Number(window.localStorage.getItem(RATE_KEY)); if (RATES.includes(saved)) setRateState(saved); } catch { /* private mode */ }
    if (!synthesis) return undefined;
    const load = () => { voice.current = pickVoice(window.speechSynthesis.getVoices()); };
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, [synthesis]);

  const releaseAudio = () => {
    if (audio.current) { audio.current.onended = null; audio.current.onerror = null; audio.current.pause(); audio.current = null; }
    if (audioUrl.current) { URL.revokeObjectURL(audioUrl.current); audioUrl.current = null; }
  };

  const stop = useCallback(() => {
    token.current += 1; queue.current = [];
    releaseAudio();
    if (synthesis) window.speechSynthesis.cancel();
    setState({ id: null, paused: false, loading: false });
  }, [synthesis]);

  const speakNext = useCallback((mine, currentRate) => {
    if (mine !== token.current) return;
    const text = queue.current.shift();
    if (!text) { setState({ id: null, paused: false, loading: false }); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    if (voice.current) { utterance.voice = voice.current; utterance.lang = voice.current.lang; } else utterance.lang = "en-IN";
    utterance.rate = currentRate;
    utterance.onend = () => speakNext(mine, currentRate);
    utterance.onerror = event => { if (event.error !== "interrupted" && event.error !== "canceled") speakNext(mine, currentRate); };
    window.speechSynthesis.speak(utterance);
  }, []);

  const speakWithBrowser = useCallback((mine, markdown, currentRate) => {
    if (!synthesis) { setState({ id: null, paused: false, loading: false }); return; }
    queue.current = speechChunks(plainText(markdown));
    setState(old => ({ ...old, loading: false }));
    speakNext(mine, currentRate);
  }, [synthesis, speakNext]);

  const play = useCallback(async (id, markdown, turnId) => {
    stop();
    const mine = token.current;
    setState({ id, paused: false, loading: Boolean(cloud && turnId && fetchAudio) });
    if (!(cloud && turnId && fetchAudio && canPlayAudio)) { speakWithBrowser(mine, markdown, rate); return; }
    const result = await fetchAudio(turnId);
    if (mine !== token.current) return;
    if (!result?.ok || !result.data?.audio) { speakWithBrowser(mine, markdown, rate); return; }
    try {
      const bytes = Uint8Array.from(atob(result.data.audio), char => char.charCodeAt(0));
      audioUrl.current = URL.createObjectURL(new Blob([bytes], { type: result.data.mime || "audio/mpeg" }));
      const player = new Audio(audioUrl.current);
      player.playbackRate = rate;
      player.onended = () => { if (mine === token.current) { releaseAudio(); setState({ id: null, paused: false, loading: false }); } };
      player.onerror = () => { if (mine === token.current) { releaseAudio(); speakWithBrowser(mine, markdown, rate); } };
      audio.current = player;
      setState({ id, paused: false, loading: false });
      await player.play();
    } catch {
      if (mine === token.current) { releaseAudio(); speakWithBrowser(mine, markdown, rate); }
    }
  }, [cloud, fetchAudio, canPlayAudio, stop, speakWithBrowser, rate]);

  const pause = useCallback(() => {
    if (audio.current) audio.current.pause(); else if (synthesis) window.speechSynthesis.pause();
    setState(old => ({ ...old, paused: true }));
  }, [synthesis]);
  const resume = useCallback(() => {
    if (audio.current) void audio.current.play().catch(() => undefined); else if (synthesis) window.speechSynthesis.resume();
    setState(old => ({ ...old, paused: false }));
  }, [synthesis]);
  const nextRate = useCallback(() => {
    setRateState(old => {
      const next = RATES[(RATES.indexOf(old) + 1) % RATES.length];
      try { window.localStorage.setItem(RATE_KEY, String(next)); } catch { /* private mode */ }
      // The provider's audio changes speed at once; the browser's voice from the next sentence.
      if (audio.current) audio.current.playbackRate = next;
      return next;
    });
  }, []);

  // Stop when the tab is hidden or the panel goes away.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") stop(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { document.removeEventListener("visibilitychange", onHide); stop(); };
  }, [stop]);

  return { supported, cloud, speakingId: state.id, paused: state.paused, loading: state.loading, rate, play, pause, resume, stop, nextRate };
}

/**
 * Dictation with the browser's speech service. The words go into the question box and are never
 * sent by themselves. Only offered where the browser has it (not Firefox), and only when an admin
 * has turned it on.
 */
export function useDictation({ onText, lang = "en-IN" }) {
  const Recognition = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState("");
  const recognition = useRef(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const stop = useCallback(() => { recognition.current?.stop(); }, []);
  const start = useCallback(() => {
    if (!Recognition || recognition.current) return;
    const rec = new Recognition();
    rec.lang = lang; rec.interimResults = true; rec.continuous = true;
    rec.onresult = event => {
      let partial = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) onTextRef.current(result[0].transcript.trim());
        else partial += result[0].transcript;
      }
      setInterim(partial.trim());
    };
    rec.onerror = event => {
      setError(event.error === "not-allowed" || event.error === "service-not-allowed" ? "Microphone access is blocked. Allow it in your browser's site settings to dictate."
        : event.error === "no-speech" ? "Didn't catch anything. Try again." : event.error === "aborted" ? "" : "Dictation stopped. Try again, or type your question.");
    };
    rec.onend = () => { recognition.current = null; setListening(false); setInterim(""); };
    recognition.current = rec;
    setError(""); setListening(true);
    try { rec.start(); } catch { recognition.current = null; setListening(false); }
  }, [Recognition, lang]);

  useEffect(() => () => { recognition.current?.abort(); }, []);
  return { supported: Boolean(Recognition), listening, interim, error, start, stop };
}
