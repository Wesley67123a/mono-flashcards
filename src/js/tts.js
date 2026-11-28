/**
 * Web Speech API Text-to-Speech helper with automatic CJK / EN / JA language detection.
 */

let speakingCallback = null;

export function isTtsSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/**
 * Strip lightweight markdown syntax before reading aloud.
 */
function cleanForSpeech(text) {
  return String(text || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\n+/g, '。')
    .trim();
}

/**
 * Detect most likely language of flashcard text.
 */
export function detectLanguage(text) {
  const sample = String(text || '');
  const jaKana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  if (jaKana >= 2) return 'ja-JP';

  const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (sample.match(/[a-zA-Z]/g) || []).length;

  if (cjk === 0 && latin > 0) return 'en-US';
  if (cjk > 0 && latin > cjk * 3) return 'en-US';
  if (cjk > 0) return 'zh-TW';
  return 'en-US';
}

export function stopSpeaking() {
  if (!isTtsSupported()) return;
  window.speechSynthesis.cancel();
  if (speakingCallback) {
    speakingCallback(false);
    speakingCallback = null;
  }
}

export function speakText(rawText, { lang = 'auto', rate = 1.0, onStateChange = null } = {}) {
  if (!isTtsSupported()) return false;
  const text = cleanForSpeech(rawText);
  if (!text) return false;

  stopSpeaking();

  const utter = new SpeechSynthesisUtterance(text);
  const resolvedLang = lang === 'auto' ? detectLanguage(text) : lang;
  utter.lang = resolvedLang;
  utter.rate = Math.min(2.0, Math.max(0.5, Number(rate) || 1.0));

  // Prefer matching voice if browser exposes voices
  const voices = window.speechSynthesis.getVoices();
  if (voices && voices.length) {
    const prefix = resolvedLang.slice(0, 2).toLowerCase();
    const exact = voices.find((v) => v.lang.toLowerCase() === resolvedLang.toLowerCase());
    const partial = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
    if (exact) utter.voice = exact;
    else if (partial) utter.voice = partial;
  }

  speakingCallback = onStateChange;
  utter.onstart = () => onStateChange && onStateChange(true);
  utter.onend = () => {
    if (speakingCallback === onStateChange) speakingCallback = null;
    onStateChange && onStateChange(false);
  };
  utter.onerror = () => {
    if (speakingCallback === onStateChange) speakingCallback = null;
    onStateChange && onStateChange(false);
  };

  window.speechSynthesis.speak(utter);
  return true;
}
