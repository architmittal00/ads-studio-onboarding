import { useCallback, useEffect, useRef, useState } from "react";

// Speak instead of type: the browser's own speech recognition turns what is said into text that lands in the message box, where it can
// be edited before sending. Nothing is sent automatically and no audio is stored by us. (Chrome and Edge send the audio to their speech
// service; Safari uses Apple's; browsers without it simply do not show the mic.)
export const DICTATION_LANGS = [
  { code: "en-IN", label: "EN", name: "English (India)" },
  { code: "hi-IN", label: "हि", name: "Hindi" },
];
const LANG_KEY = "sentinel-chat-dictation-lang";

const ERRORS = {
  "not-allowed": "Microphone access is blocked. Allow it for this site in your browser's address bar, then try again.",
  "service-not-allowed": "Microphone access is blocked. Allow it for this site in your browser's address bar, then try again.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition could not reach its service. Check your connection and try again.",
};

export function useDictation({ getText, setText }) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const [lang, setLangState] = useState("en-IN");
  const rec = useRef(null);
  const base = useRef("");
  const finals = useRef("");
  const discard = useRef(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- feature detection and the saved language need the browser
    setSupported(typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition));
    try { const saved = localStorage.getItem(LANG_KEY); if (saved && DICTATION_LANGS.some((l) => l.code === saved)) setLangState(saved); } catch { /* storage unavailable */ }
  }, []);

  // discard: the text was just sent, so what the recogniser still holds must not come back into the box.
  const stop = useCallback((drop = false) => { discard.current = drop === true; try { rec.current?.stop(); } catch { /* already stopped */ } }, []);
  useEffect(() => () => { try { rec.current?.abort(); } catch { /* gone */ } }, []);

  const start = useCallback(() => {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return;
    setError("");
    discard.current = false;
    const r = new Ctor();
    r.lang = lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    const current = getText();
    base.current = current && !/\s$/.test(current) ? `${current} ` : current;
    finals.current = "";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finals.current += `${t.trim()} `; else interim += t;
      }
      setText(`${base.current}${finals.current}${interim}`.replace(/ {2,}/g, " ").slice(0, 3000));
    };
    r.onerror = (e) => { if (e.error && e.error !== "no-speech" && e.error !== "aborted") setError(ERRORS[e.error] || "Voice input stopped unexpectedly."); };
    r.onend = () => { setListening(false); if (!discard.current) setText(`${base.current}${finals.current}`.trimEnd().slice(0, 3000) || getText()); discard.current = false; rec.current = null; };
    rec.current = r;
    try { r.start(); setListening(true); } catch { setError("Could not start voice input."); }
  }, [lang, getText, setText]);

  const toggle = useCallback(() => (listening ? stop() : start()), [listening, start, stop]);
  const setLang = useCallback((code) => { setLangState(code); try { localStorage.setItem(LANG_KEY, code); } catch { /* ignore */ } }, []);
  return { supported, listening, error, clearError: () => setError(""), toggle, stop, lang, setLang };
}
