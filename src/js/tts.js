/**
 * Web Speech API Text-to-Speech helper with:
 * - Adjustable rate (very slow 0.4x -> fast 1.6x)
 * - Adjustable pitch (0.6 -> 1.5)
 * - Rhythm / phrasing pauses between sentences and lines
 * - Automatic CJK / EN / JA language detection
 */

let speakingCallback = null;
let pauseTimer = null;
let playbackSession = 0;

export function isTtsSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/**
 * Strip lightweight markdown syntax while keeping sentence structure for rhythm pauses.
 */
export function cleanForSpeech(text) {
  return String(text || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/^\s*[-*•^]+\s*/gm, '')
    .replace(/[（(]\s*\d+(?:\s*[,，]\s*\d+)*\s*(?:m|marks?|分)?\s*[）)]/gi, '')
    .replace(/[\[【（(]\s*max\.?\s*\d+\s*[\]】）)]/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Split text into rhythmic phrase segments for natural pauses.
 */
function splitIntoSegments(text) {
  const normalized = cleanForSpeech(text);
  if (!normalized) return [];

  const rawLines = normalized.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const segments = [];

  for (const line of rawLines) {
    // Split on sentence-ending punctuation while keeping short chunks together
    const parts = line
      .split(/(?<=[。！？；?!;])\s*|(?<=\.)\s+(?=[A-Z0-9])/g)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      segments.push(p);
    }
  }
  return segments;
}

/**
 * Split text into <= maxLen chunks suitable for HTTP <audio> TTS streams.
 */
export function splitAudioChunks(text, maxLen = 160) {
  const segments = splitIntoSegments(text);
  const chunks = [];
  for (const seg of segments) {
    if (seg.length <= maxLen) {
      chunks.push(seg);
      continue;
    }
    const subParts = seg.split(/(?<=[，,：:])\s*/g).filter(Boolean);
    for (const sub of subParts) {
      let remaining = sub.trim();
      while (remaining.length > maxLen) {
        let cut = maxLen;
        const spaceIdx = remaining.lastIndexOf(' ', maxLen);
        if (spaceIdx > Math.floor(maxLen * 0.45)) cut = spaceIdx;
        chunks.push(remaining.slice(0, cut).trim());
        remaining = remaining.slice(cut).trim();
      }
      if (remaining) chunks.push(remaining);
    }
  }
  return chunks;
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
  playbackSession += 1;
  if (pauseTimer) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
  if (isTtsSupported()) {
    window.speechSynthesis.cancel();
  }
  if (speakingCallback) {
    speakingCallback(false);
    speakingCallback = null;
  }
}

export function speakText(
  rawText,
  { lang = 'auto', rate = 0.85, pitch = 1.0, pauseMs = 380, volume = 1.0, onStateChange = null } = {}
) {
  if (!isTtsSupported()) return false;
  const resolvedVolume = Math.min(1.0, Math.max(0.0, Number(volume ?? 1.0)));
  if (resolvedVolume <= 0) return false;
  const segments = splitIntoSegments(rawText);
  if (!segments.length) return false;

  stopSpeaking();
  const sessionId = playbackSession;
  speakingCallback = onStateChange;

  const resolvedRate = Math.min(2.0, Math.max(0.05, Number(rate) || 0.85));
  const resolvedPitch = Math.min(25, Math.max(0.01, Number(pitch) || 1.0));
  const resolvedPause = Math.max(0, Number(pauseMs) || 0);
  const voices = window.speechSynthesis.getVoices();

  const pickVoice = (segLang) => {
    if (!voices || !voices.length) return null;
    const prefix = segLang.slice(0, 2).toLowerCase();
    return (
      voices.find((v) => v.lang.toLowerCase() === segLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
      null
    );
  };

  let idx = 0;
  onStateChange && onStateChange(true);

  const speakNext = () => {
    if (sessionId !== playbackSession) return;
    if (idx >= segments.length) {
      if (speakingCallback === onStateChange) speakingCallback = null;
      onStateChange && onStateChange(false);
      return;
    }

    const seg = segments[idx];
    const segLang = lang === 'auto' ? detectLanguage(seg) : lang;
    const utter = new SpeechSynthesisUtterance(seg);
    utter.lang = segLang;
    utter.rate = resolvedRate;
    utter.pitch = resolvedPitch;
    utter.volume = resolvedVolume;

    const voice = pickVoice(segLang);
    if (voice) utter.voice = voice;

    utter.onend = () => {
      if (sessionId !== playbackSession) return;
      idx += 1;
      if (idx >= segments.length) {
        if (speakingCallback === onStateChange) speakingCallback = null;
        onStateChange && onStateChange(false);
        return;
      }
      if (resolvedPause > 0) {
        pauseTimer = setTimeout(speakNext, resolvedPause);
      } else {
        speakNext();
      }
    };

    utter.onerror = () => {
      if (sessionId !== playbackSession) return;
      if (speakingCallback === onStateChange) speakingCallback = null;
      onStateChange && onStateChange(false);
    };

    window.speechSynthesis.speak(utter);
  };

  speakNext();
  return true;
}
