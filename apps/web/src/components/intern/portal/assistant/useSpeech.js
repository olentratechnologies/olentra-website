"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { pickVoice, plainText, speechChunks } from "@/lib/intern/assistant-ui.mjs";

const RATE_KEY = "olentra.assistant.speechRate.v1";
export const RATES = [1, 1.25, 1.5, 0.75];

/**
 * Read aloud with the browser's own voices (speechSynthesis): free, and the text never leaves the
 * device. One answer at a time; reading stops when the panel closes, a new question is asked, or
 * the tab is hidden.
 */
export function useReadAloud() {
  const supported = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const [state, setState] = useState({ id: null, paused: false });
  const [rate, setRateState] = useState(1);
  const queue = useRef([]), token = useRef(0), voice = useRef(null);

  useEffect(() => {
    if (!supported) return undefined;
    try { const saved = Number(window.localStorage.getItem(RATE_KEY)); if (RATES.includes(saved)) setRateState(saved); } catch { /* private mode */ }
    const load = () => { voice.current = pickVoice(window.speechSynthesis.getVoices()); };
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, [supported]);

  const stop = useCallback(() => {
    if (!supported) return;
    token.current += 1; queue.current = [];
    window.speechSynthesis.cancel();
    setState({ id: null, paused: false });
  }, [supported]);

  const speakNext = useCallback((mine, currentRate) => {
    if (mine !== token.current) return;
    const text = queue.current.shift();
    if (!text) { setState({ id: null, paused: false }); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    if (voice.current) { utterance.voice = voice.current; utterance.lang = voice.current.lang; } else utterance.lang = "en-IN";
    utterance.rate = currentRate;
    utterance.onend = () => speakNext(mine, currentRate);
    utterance.onerror = event => { if (event.error !== "interrupted" && event.error !== "canceled") speakNext(mine, currentRate); };
    window.speechSynthesis.speak(utterance);
  }, []);

  const play = useCallback((id, markdown) => {
    if (!supported) return;
    stop();
    const mine = token.current;
    queue.current = speechChunks(plainText(markdown));
    setState({ id, paused: false });
    speakNext(mine, rate);
  }, [supported, stop, speakNext, rate]);

  const pause = useCallback(() => { if (supported) { window.speechSynthesis.pause(); setState(old => ({ ...old, paused: true })); } }, [supported]);
  const resume = useCallback(() => { if (supported) { window.speechSynthesis.resume(); setState(old => ({ ...old, paused: false })); } }, [supported]);
  const nextRate = useCallback(() => {
    setRateState(old => {
      const next = RATES[(RATES.indexOf(old) + 1) % RATES.length];
      try { window.localStorage.setItem(RATE_KEY, String(next)); } catch { /* private mode */ }
      return next;
    });
  }, []);

  // Stop when the tab is hidden or the panel goes away.
  useEffect(() => {
    if (!supported) return undefined;
    const onHide = () => { if (document.visibilityState === "hidden") stop(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { document.removeEventListener("visibilitychange", onHide); stop(); };
  }, [supported, stop]);

  return { supported, speakingId: state.id, paused: state.paused, rate, play, pause, resume, stop, nextRate };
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
