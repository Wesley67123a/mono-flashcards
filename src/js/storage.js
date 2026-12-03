/**
 * Local persistence for study progress, settings, local custom decks, and daily streaks.
 */

const KEYS = {
  PROGRESS: 'mono_fc_progress_v1',
  SETTINGS: 'mono_fc_settings_v1',
  LOCAL_DECKS: 'mono_fc_local_decks_v1',
  CUSTOM_MC: 'mono_fc_custom_mc_v1',
  ACTIVITY: 'mono_fc_activity_v1',
  GITHUB_TOKEN: 'mono_fc_gh_token_v1'
};

export const DEFAULT_SETTINGS = {
  theme: 'dark',          // 'dark' | 'light' | 'system'
  wallpaper: 'mist',      // 'mist' | 'waves' | 'rain' | 'dust' | 'none'
  ratingMode: 'simple',   // 'simple' (2 buttons like screenshot) | 'srs' (4 SM-2 buttons)
  requeueUnknown: true,   // re-test missed cards in the same session
  shuffle: false,
  reverseSides: false,
  typingMode: false,      // follow-along typing box on answer side
  typingBlind: false,     // false = ghosted copywork guide, true = blind dictation
  photoAutoCrop: true,    // auto-crop uniform margins/frames on diagrams & photos
  photoAdaptDark: true,   // adapt diagrams & labels to dark/light mode automatically
  answerOcclusion: false, // random keyword occlusion on answer card
  occlusionRatio: 0.38,   // fraction of keywords masked when occlusion is on
  occlusionAutoFlash: false,   // auto-flash occluded blanks periodically
  occlusionRandomFlash: true,  // flash random blanks instead of all at once
  occlusionFlashCount: '2',    // '1' | '2' | '3' | '5' | 'half' | 'all'
  occlusionFlashDurationMs: 850,
  occlusionFlashIntervalMs: 1600,
  autoSpeakFront: false,
  autoSpeakBack: false,
  speechRate: 0.85,
  speechPitch: 1.0,
  speechPauseMs: 380,     // rhythm pause between sentences/lines in ms
  speechVolume: 1.0,      // 0.0 - 1.0
  protectBgAudio: false,  // mute all TTS & timer chimes so iOS YouTube Music is never interrupted
  speechLang: 'auto',     // 'auto' | 'zh-TW' | 'zh-HK' | 'en-US' | 'ja-JP'
  fontSize: 'normal',     // 'normal' | 'large' | 'xlarge'
  hideMastery: false,     // hide 新卡片 / 學習中 / 已熟記 labels
  showAnswerDirectly: false, // show back answer directly without flipping
  timerAutoNext: false,   // auto-advance to next card when countdown timer finishes
  stealthCorner: 'bottom-right', // 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right'
  showShortcuts: false,
  requireFlipToRate: false,
  githubOwner: '',        // auto-detected if empty
  githubRepo: '',
  githubBranch: 'main',
  githubFolder: 'decks',
  lastDeckId: '',
  lastChapterFilter: 'all',
  lastStudyFilter: 'all',
  lastCardId: ''
};

function safeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...safeRead(KEYS.SETTINGS, {}) };
}

export function saveSettings(settings) {
  safeWrite(KEYS.SETTINGS, settings);
}

export function loadProgressMap() {
  return safeRead(KEYS.PROGRESS, {});
}

export function saveProgressMap(map) {
  safeWrite(KEYS.PROGRESS, map);
}

export function loadLocalDecks() {
  return safeRead(KEYS.LOCAL_DECKS, []);
}

export function saveLocalDecks(decks) {
  safeWrite(KEYS.LOCAL_DECKS, decks);
}

export function loadCustomMcQuestions() {
  return safeRead(KEYS.CUSTOM_MC, []);
}

export function saveCustomMcQuestions(questions) {
  safeWrite(KEYS.CUSTOM_MC, questions);
}

export function loadGithubToken() {
  try {
    return localStorage.getItem(KEYS.GITHUB_TOKEN) || '';
  } catch {
    return '';
  }
}

export function saveGithubToken(token) {
  try {
    if (token && token.trim()) {
      localStorage.setItem(KEYS.GITHUB_TOKEN, token.trim());
    } else {
      localStorage.removeItem(KEYS.GITHUB_TOKEN);
    }
  } catch {
    // ignore
  }
}

/**
 * Daily review activity tracking for study streaks.
 * Stored as { "YYYY-MM-DD": count }
 */
export function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function loadActivity() {
  return safeRead(KEYS.ACTIVITY, {});
}

export function recordReviewActivity(count = 1) {
  const activity = loadActivity();
  const key = todayKey();
  activity[key] = (activity[key] || 0) + count;
  safeWrite(KEYS.ACTIVITY, activity);
  return activity;
}

export function computeStreak(activity) {
  const map = activity || loadActivity();
  const now = new Date();
  let streak = 0;

  // Check if user studied today; if not, check from yesterday so active streak stays visible
  let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!map[todayKey(cursor)]) {
    cursor.setDate(cursor.getDate() - 1);
  }

  while (map[todayKey(cursor)] > 0) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function getRecentActivityDays(days = 14) {
  const map = loadActivity();
  const result = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = todayKey(d);
    result.push({
      date: key,
      count: map[key] || 0
    });
  }
  return result;
}

/**
 * Export & Import full backup JSON (progress + activity + local decks).
 */
export function exportBackupData() {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      progress: loadProgressMap(),
      activity: loadActivity(),
      localDecks: loadLocalDecks()
    },
    null,
    2
  );
}

export function importBackupData(jsonText) {
  const data = JSON.parse(jsonText);
  if (!data || typeof data !== 'object') {
    throw new Error('無效的備份檔案格式');
  }
  if (data.progress && typeof data.progress === 'object') {
    saveProgressMap({ ...loadProgressMap(), ...data.progress });
  }
  if (data.activity && typeof data.activity === 'object') {
    const merged = { ...loadActivity() };
    for (const [k, v] of Object.entries(data.activity)) {
      merged[k] = Math.max(merged[k] || 0, Number(v) || 0);
    }
    safeWrite(KEYS.ACTIVITY, merged);
  }
  if (Array.isArray(data.localDecks)) {
    const existing = loadLocalDecks();
    const existingIds = new Set(existing.map((d) => d.id));
    const merged = [...existing];
    for (const deck of data.localDecks) {
      if (deck && deck.id && !existingIds.has(deck.id)) {
        merged.push(deck);
      }
    }
    saveLocalDecks(merged);
  }
}
