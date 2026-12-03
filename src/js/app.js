/**
 * Mono Cards — Main Application Controller
 * Minimalist monochrome flashcard study app with:
 * - Native .docx / .md / .csv / .tsv / .txt / .json support
 * - In-page chapter & study filters (no OS <select> popups)
 * - Answer card random keyword occlusion (Cloze)
 * - Configurable TTS speed (very slow -> fast), pitch, and rhythm pauses
 * - Unified Settings modal merging Decks & GitHub Sync
 */

import { parseDeckContent, exportDeck, isSupportedDeckFile, titleFromFilename } from './parser.js';
import { parseDocxArrayBuffer } from './docx.js';
import { BIO_DIAGRAMS } from './bioDiagrams.js';
import { MC_QUESTIONS } from './mcBank.js';
import { initWallpaper, updateWallpaper } from './wallpaper.js';
import { extractTypableText, evaluateTyping } from './typing.js';
import {
  processAdaptivePhoto,
  remapPercentCoords,
  saveCardPhoto,
  getCardPhoto,
  deleteCardPhoto,
  fileToOptimizedDataUrl
} from './photoSystem.js';
import {
  defaultCardProgress,
  getCardStatus,
  isCardDue,
  scheduleReview,
  previewIntervalLabel
} from './srs.js';
import {
  loadSettings,
  saveSettings,
  loadProgressMap,
  saveProgressMap,
  loadLocalDecks,
  saveLocalDecks,
  loadCustomMcQuestions,
  saveCustomMcQuestions,
  loadGithubToken,
  saveGithubToken,
  recordReviewActivity,
  computeStreak,
  getRecentActivityDays,
  todayKey,
  loadActivity,
  exportBackupData,
  importBackupData
} from './storage.js';
import { isTtsSupported, speakText, stopSpeaking, detectLanguage, splitAudioChunks } from './tts.js';
import {
  resolveRepoConfig,
  getGitHubUploadUrl,
  hydrateDeck,
  loadDecksFromManifest,
  syncDecksFromGitHubApi,
  uploadDeckToGitHub
} from './github.js';

const ALL_DECKS_ID = '__ALL__';

const FILTER_LABELS = {
  all: '全部卡片',
  due: '今日到期',
  unmastered: '未熟卡片',
  starred: '僅星號卡'
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'been', 'were', 'they', 'this', 'that',
  'with', 'from', 'into', 'than', 'then', 'when', 'which', 'will', 'would', 'could',
  'should', 'their', 'there', 'these', 'those', 'such', 'each', 'more', 'most',
  'other', 'some', 'what', 'while', 'where', 'about', 'after', 'before', 'between',
  'during', 'under', 'over', 'also', 'thus', 'hence', 'e.g', 'etc', 'may', 'used'
]);

const SAMPLE_TEMPLATES = {
  md: `# 商務英語文法
Q: 在商務信函中，「be eligible to...」後應接何種動詞形式？
A: 原形動詞（base form），例如 be eligible to apply。
H: 此處 to 為不定詞，非介系詞
T: 文法, 商務

---

Q: 「look forward to...」後面應接原形動詞還是動名詞 (V-ing)？
A: 動名詞 (V-ing) 或名詞，例如 look forward to hearing from you。
H: 此處 to 為介系詞
T: 文法, 商務`,
  line: `eligible :: 有資格的、符合條件的
reimburse :: 報銷、償還費用
mitigate :: 減輕、緩和
discrepancy :: 差異、不一致`,
  csv: `front,back,hint,tags
Active Recall,主動回想：不看答案主動從腦中提取資訊,比反覆重讀更有效,學習法
Spaced Repetition,間隔重複：在快遺忘前再次複習,SM-2 演算法,學習法`
};

// ============================================================================
// Application State
// ============================================================================

const state = {
  settings: loadSettings(),
  progressMap: loadProgressMap(),
  githubDecks: [],
  localDecks: [],
  activeDeckId: '',
  chapterFilter: 'all',
  studyFilter: 'all', // 'all' | 'due' | 'unmastered' | 'starred'
  browseFilter: 'all',
  browseSearch: '',
  chapterSearch: '',

  // Active study session
  queue: [],            // array of { card, isRetry }
  sessionTotal: 0,
  completedIds: new Set(),
  viewedIds: new Set(),
  missedIds: new Set(),
  firstSeenIds: new Set(),
  firstTryKnownIds: new Set(),
  isFlipped: false,
  hintRevealed: false,
  isAnimatingAdvance: false,
  undoStack: [],
  prevStack: [],

  // Answer occlusion state for current card
  occlusionSeed: 1,
  occlusionRevealedAll: false,
  occlusionFlashTimer: null,
  occlusionPeekTimer: null,

  // .docx Reader Mode state
  viewMode: 'study', // 'study' | 'reader'
  readerSearch: '',
  readerSeed: 101,
  readerRevealedAll: false,
  stealthActive: false,
  sleepAudioActive: false,
  sleepAudioPaused: false,
  sleepAudioTimer: null,
  sleepNextTriggerAt: 0,
  sleepChunks: [],
  sleepChunkIndex: 0,
  sleepChunkUrlIndex: 0,
  bio: {
    diagramId: 'heart',
    mode: 'xy', // 'xy' | 'occlude'
    xyPins: [], // [{ label: 'X', partId }]
    revealedIds: new Set()
  },
  mc: {
    order: [],
    idx: 0,
    answers: {}, // { [questionId]: 'A' | 'B' | 'C' | 'D' }
    shuffled: false
  },
  customMcQuestions: loadCustomMcQuestions(),
  pendingMcPhotoRaw: '',
  typingTarget: '',
  typingComposing: false,
  photoRenderSeq: 0,

  // Countdown timer state (1 / 3 / 5 min)
  timer: {
    durationSec: 0,
    remainingSec: 0,
    running: false,
    paused: false,
    intervalId: null
  },

  // Overlay & Settings tab state
  activeOverlay: null,
  settingsTab: 'decks'
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const els = {
  root: document.documentElement,
  wallpaperCanvas: $('wallpaper-canvas'),
  btnModeStudy: $('btn-mode-study'),
  btnChapterPicker: $('btn-chapter-picker'),
  chapterPickerLabel: $('chapter-picker-label'),
  btnFilterPicker: $('btn-filter-picker'),
  filterPickerLabel: $('filter-picker-label'),
  popoverFilter: $('popover-filter'),
  btnTimer: $('btn-timer'),
  timerLabel: $('timer-label'),
  popoverTimer: $('popover-timer'),
  timerDivider: $('timer-divider'),
  btnTimerPause: $('btn-timer-pause'),
  btnTimerStop: $('btn-timer-stop'),
  btnTimerAutoNext: $('btn-timer-autonext'),
  btnTools: $('btn-tools'),
  popoverTools: $('popover-tools'),
  btnTypeToggle: $('btn-type-toggle'),
  btnWallpaper: $('btn-wallpaper'),
  popoverWallpaper: $('popover-wallpaper'),
  btnOcclusion: $('btn-occlusion'),
  btnShuffle: $('btn-shuffle'),
  btnReverse: $('btn-reverse'),
  btnStealth: $('btn-stealth'),
  btnReader: $('btn-reader'),
  btnBio: $('btn-bio'),
  btnMc: $('btn-mc'),
  btnDailyMc: $('btn-daily-mc'),
  dailyMcCount: $('daily-mc-count'),
  btnSleepAudio: $('btn-sleep-audio'),
  btnBrowse: $('btn-browse'),
  btnTheme: $('btn-theme'),
  iconMoon: $('icon-theme-moon'),
  iconSun: $('icon-theme-sun'),
  btnSettings: $('btn-settings'),

  progressTrack: $('progress-track'),
  progressFill: $('progress-fill'),
  progressCounter: $('progress-counter'),

  studyStage: $('study-stage'),
  completeStage: $('complete-stage'),
  emptyStage: $('empty-stage'),
  readerStage: $('reader-stage'),
  bioStage: $('bio-stage'),
  mcStage: $('mc-stage'),
  mcTopicBadge: $('mc-topic-badge'),
  mcScorePill: $('mc-score-pill'),
  btnMcAdd: $('btn-mc-add'),
  btnMcPhotoAdapt: $('btn-mc-photo-adapt'),
  btnMcShuffle: $('btn-mc-shuffle'),
  btnMcReset: $('btn-mc-reset'),
  btnMcBack: $('btn-mc-back'),
  mcJumpStrip: $('mc-jump-strip'),
  mcQId: $('mc-q-id'),
  mcQTag: $('mc-q-tag'),
  mcDirections: $('mc-directions'),
  mcDiagramWrap: $('mc-diagram-wrap'),
  mcDiagramImg: $('mc-diagram-img'),
  mcQuestionText: $('mc-question-text'),
  mcColHeader: $('mc-col-header'),
  mcOptionsList: $('mc-options-list'),
  btnMcPrev: $('btn-mc-prev'),
  mcProgressLabel: $('mc-progress-label'),
  btnMcNext: $('btn-mc-next'),
  bioDiagramTabs: $('bio-diagram-tabs'),
  btnBioPhotoAdapt: $('btn-bio-photo-adapt'),
  btnBioMode: $('btn-bio-mode'),
  btnBioReroll: $('btn-bio-reroll'),
  btnBioReveal: $('btn-bio-reveal'),
  btnBioBack: $('btn-bio-back'),
  bioCanvasWrap: $('bio-canvas-wrap'),
  bioDiagramImg: $('bio-diagram-img'),
  bioPinsLayer: $('bio-pins-layer'),
  bioQaPanel: $('bio-qa-panel'),
  readerTitle: $('reader-title'),
  readerMeta: $('reader-meta'),
  btnReaderOpenFile: $('btn-reader-open-file'),
  btnReaderBack: $('btn-reader-back'),
  readerSearch: $('reader-search'),
  btnReaderOcclusion: $('btn-reader-occlusion'),
  btnReaderCycleRatio: $('btn-reader-cycle-ratio'),
  btnReaderFlash: $('btn-reader-flash'),
  btnReaderReroll: $('btn-reader-reroll'),
  btnReaderReveal: $('btn-reader-reveal'),
  readerDocBody: $('reader-doc-body'),

  stealthOverlay: $('stealth-overlay'),
  stealthCounter: $('stealth-counter'),
  btnStealthCorner: $('btn-stealth-corner'),
  btnStealthExit: $('btn-stealth-exit'),
  stealthBody: $('stealth-body'),
  stealthSideTag: $('stealth-side-tag'),
  stealthText: $('stealth-text'),
  btnStealthPrev: $('btn-stealth-prev'),
  btnStealthUnknown: $('btn-stealth-unknown'),
  btnStealthKnown: $('btn-stealth-known'),
  btnStealthNext: $('btn-stealth-next'),

  sourceLabel: $('source-label'),
  cardMetaDot: $('card-meta-dot'),
  cardStatusLabel: $('card-status-label'),
  retryBadge: $('retry-badge'),
  btnPrevCard: $('btn-prev-card'),
  btnNextCard: $('btn-next-card'),
  btnUndo: $('btn-undo'),

  cardScene: $('card-scene'),
  cardPhotoInput: $('card-photo-input'),
  flashcard: $('flashcard'),
  frontSideLabel: $('front-side-label'),
  backSideLabel: $('back-side-label'),
  frontTags: $('front-tags'),
  backTags: $('back-tags'),
  occlusionBar: $('occlusion-bar'),
  btnCycleOcclusion: $('btn-cycle-occlusion'),
  btnFlashOcclusion: $('btn-flash-occlusion'),
  btnRerollOcclusion: $('btn-reroll-occlusion'),
  btnRevealOcclusion: $('btn-reveal-occlusion'),
  btnPhotoFront: $('btn-photo-front'),
  btnPhotoBack: $('btn-photo-back'),
  cardFrontPhotoWrap: $('card-front-photo-wrap'),
  cardFrontPhoto: $('card-front-photo'),
  btnRemovePhotoFront: $('btn-remove-photo-front'),
  cardBackPhotoWrap: $('card-back-photo-wrap'),
  cardBackPhoto: $('card-back-photo'),
  btnRemovePhotoBack: $('btn-remove-photo-back'),
  btnTypeFront: $('btn-type-front'),
  btnTypeBack: $('btn-type-back'),
  typingPanel: $('typing-panel'),
  typingStatus: $('typing-status'),
  btnTypingBlind: $('btn-typing-blind'),
  btnTypingReset: $('btn-typing-reset'),
  typingGuide: $('typing-guide'),
  typingInput: $('typing-input'),
  btnStarFront: $('btn-star-front'),
  btnStarBack: $('btn-star-back'),
  btnTranslateFront: $('btn-translate-front'),
  btnTranslateBack: $('btn-translate-back'),
  btnTtsFront: $('btn-tts-front'),
  btnTtsBack: $('btn-tts-back'),
  cardFrontContent: $('card-front-content'),
  cardFrontTranslation: $('card-front-translation'),
  cardBackQuestion: $('card-back-question'),
  cardBackContent: $('card-back-content'),
  cardBackTranslation: $('card-back-translation'),
  cardHintWrap: $('card-hint-wrap'),
  btnHint: $('btn-hint'),
  cardHintText: $('card-hint-text'),
  cardBackHint: $('card-back-hint'),
  backFlipPrompt: $('back-flip-prompt'),

  ratingPrompt: $('rating-prompt'),
  ratingSimple: $('rating-simple'),
  ratingSrs: $('rating-srs'),
  btnUnknown: $('btn-unknown'),
  btnKnown: $('btn-known'),
  srsInt1: $('srs-int-1'),
  srsInt2: $('srs-int-2'),
  srsInt3: $('srs-int-3'),
  srsInt4: $('srs-int-4'),
  shortcutsStrip: $('shortcuts-strip'),

  completeTitle: $('complete-title'),
  completeSubtitle: $('complete-subtitle'),
  statTotal: $('stat-total'),
  statAccuracy: $('stat-accuracy'),
  statMissed: $('stat-missed'),
  statStreak: $('stat-streak'),
  btnReviewMissed: $('btn-review-missed'),
  btnRestartShuffle: $('btn-restart-shuffle'),
  btnRestartNormal: $('btn-restart-normal'),
  btnCompleteDecks: $('btn-complete-decks'),

  emptyTitle: $('empty-title'),
  emptySubtitle: $('empty-subtitle'),
  btnEmptyShowAll: $('btn-empty-show-all'),
  btnEmptyAdd: $('btn-empty-add'),

  backdrop: $('overlay-backdrop'),
  modalChapters: $('modal-chapters'),
  chaptersModalSubtitle: $('chapters-modal-subtitle'),
  chapterSearch: $('chapter-search'),
  chapterList: $('chapter-list'),

  drawerBrowse: $('drawer-browse'),
  browseSummary: $('browse-summary'),
  browseSearch: $('browse-search'),
  browseFilterPills: $('browse-filter-pills'),
  browseList: $('browse-list'),
  btnExportMd: $('btn-export-md'),
  btnExportCsv: $('btn-export-csv'),
  btnExportJson: $('btn-export-json'),
  btnResetDeckProgress: $('btn-reset-deck-progress'),

  modalCreator: $('modal-creator'),
  creatorTitle: $('creator-title'),
  creatorFilename: $('creator-filename'),
  creatorContent: $('creator-content'),
  creatorCount: $('creator-count'),
  btnCreatorSaveLocal: $('btn-creator-save-local'),
  btnCreatorUploadGh: $('btn-creator-upload-gh'),
  btnCreatorDownload: $('btn-creator-download'),
  fileDropzone: $('file-dropzone'),
  fileInput: $('file-input'),
  btnPickFiles: $('btn-pick-files'),
  guideUploadLink: $('guide-upload-link'),

  modalMcAdd: $('modal-mc-add'),
  mcPhotoInput: $('mc-photo-input'),
  mcUploadPreview: $('mc-upload-preview'),
  mcUploadPlaceholder: $('mc-upload-placeholder'),
  btnMcPickPhoto: $('btn-mc-pick-photo'),
  mcNewQuestion: $('mc-new-question'),
  mcNewA: $('mc-new-a'),
  mcNewWhyA: $('mc-new-why-a'),
  mcNewB: $('mc-new-b'),
  mcNewWhyB: $('mc-new-why-b'),
  mcNewC: $('mc-new-c'),
  mcNewWhyC: $('mc-new-why-c'),
  mcNewD: $('mc-new-d'),
  mcNewWhyD: $('mc-new-why-d'),
  mcNewAnswer: $('mc-new-answer'),
  mcNewTopic: $('mc-new-topic'),
  btnMcSaveNew: $('btn-mc-save-new'),

  modalSettings: $('modal-settings'),
  settingsActiveDeckSub: $('settings-active-deck-sub'),
  settingsTabs: $('settings-tabs'),
  ghRepoLabel: $('gh-repo-label'),
  ghFolderLabel: $('gh-folder-label'),
  btnSyncGh: $('btn-sync-gh'),
  linkUploadGh: $('link-upload-gh'),
  btnOpenCreator: $('btn-open-creator'),
  btnStudyAllDecks: $('btn-study-all-decks'),
  deckList: $('deck-list'),

  statsStreak: $('stats-streak'),
  statsToday: $('stats-today'),
  statsMastered: $('stats-mastered'),
  statsDue: $('stats-due'),
  activityBars: $('activity-bars'),
  setTheme: $('set-theme'),
  setWallpaper: $('set-wallpaper'),
  setTypingMode: $('set-typing-mode'),
  setPhotoAutocrop: $('set-photo-autocrop'),
  setPhotoAdaptDark: $('set-photo-adapt-dark'),
  setRatingMode: $('set-rating-mode'),
  setFontSize: $('set-font-size'),
  setOcclusion: $('set-occlusion'),
  occlusionRatioPresets: $('occlusion-ratio-presets'),
  setOcclusionFlash: $('set-occlusion-flash'),
  setOcclusionRandomFlash: $('set-occlusion-random-flash'),
  flashCountPresets: $('flash-count-presets'),
  setFlashDuration: $('set-flash-duration'),
  flashDurationVal: $('flash-duration-val'),
  flashDurationPresets: $('flash-duration-presets'),
  setFlashInterval: $('set-flash-interval'),
  flashIntervalVal: $('flash-interval-val'),
  flashIntervalPresets: $('flash-interval-presets'),
  setHideMastery: $('set-hide-mastery'),
  setShowAnswerDirectly: $('set-show-answer-directly'),
  setRequeue: $('set-requeue'),
  setShortcuts: $('set-shortcuts'),
  setSpeechLang: $('set-speech-lang'),
  setSpeechRate: $('set-speech-rate'),
  speechRateVal: $('speech-rate-val'),
  ratePresets: $('rate-presets'),
  setSpeechPitch: $('set-speech-pitch'),
  speechPitchVal: $('speech-pitch-val'),
  pitchPresets: $('pitch-presets'),
  setProtectBgAudio: $('set-protect-bg-audio'),
  setSpeechVolume: $('set-speech-volume'),
  speechVolumeVal: $('speech-volume-val'),
  pausePresets: $('pause-presets'),
  btnTestTts: $('btn-test-tts'),
  setAutoSpeakFront: $('set-auto-speak-front'),
  setAutoSpeakBack: $('set-auto-speak-back'),
  setGhOwner: $('set-gh-owner'),
  setGhRepo: $('set-gh-repo'),
  setGhBranch: $('set-gh-branch'),
  setGhFolder: $('set-gh-folder'),
  setGhToken: $('set-gh-token'),
  btnSaveGhConfig: $('btn-save-gh-config'),
  btnBackupExport: $('btn-backup-export'),
  btnBackupImport: $('btn-backup-import'),
  backupFileInput: $('backup-file-input'),

  modalShortcuts: $('modal-shortcuts'),
  toast: $('toast'),
  dragOverlay: $('drag-overlay')
};

// ============================================================================
// Helpers & Safe Formatting
// ============================================================================

let toastTimer = null;
function showToast(message, duration = 2400) {
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove('visible');
  }, duration);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(line) {
  return escapeHtml(line)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
}

function renderCardMarkdown(raw) {
  return String(raw ?? '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (/^\*[^*\s].*[^*]$/.test(trimmed) && !/\*[^*]+\*/.test(trimmed)) {
        return `<span class="card-citation">${escapeHtml(trimmed.slice(1).trim())}</span>`;
      }
      if (trimmed.startsWith('^')) {
        return `<span class="card-note-line">${renderInlineMarkdown(line)}</span>`;
      }
      return renderInlineMarkdown(line);
    })
    .join('\n');
}

/**
 * Deterministic pseudo-random helper for consistent per-card keyword occlusion.
 */
function seededFraction(seed, index) {
  let x = (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
}

/**
 * Render answer text with random keyword occlusion (Cloze blanks).
 * Never occludes ^ note lines, * citations, mark numbers like (1), or short function words.
 */
function renderAnswerWithOcclusion(raw, seed, ratio, revealedAll) {
  if (revealedAll) {
    return renderCardMarkdown(raw);
  }

  let tokenIndex = 0;
  const lines = String(raw ?? '').split('\n');

  const occludeLine = (line) => {
    const trimmed = line.trim();
    if (/^\*[^*\s].*[^*]$/.test(trimmed) && !/\*[^*]+\*/.test(trimmed)) {
      return `<span class="card-citation">${escapeHtml(trimmed.slice(1).trim())}</span>`;
    }
    if (trimmed.startsWith('^')) {
      return `<span class="card-note-line">${renderInlineMarkdown(line)}</span>`;
    }

    const fullBlind = ratio >= 0.99;
    // Tokenize into English words, CJK chunks, or other characters
    const tokenRe = fullBlind
      ? /([A-Za-z]+(?:[-'][A-Za-z]+)*|[\u4e00-\u9fff]+)/g
      : /([A-Za-z]+(?:[-'][A-Za-z]+)*|[\u4e00-\u9fff]{2,4})/g;
    let lastIdx = 0;
    let out = '';
    let m;

    // Collect candidate positions first so we guarantee at least 1 masked term if line has content
    const candidates = [];
    while ((m = tokenRe.exec(line)) !== null) {
      const word = m[0];
      const isEn = /^[A-Za-z]/.test(word);
      const isStop = !fullBlind && isEn && (word.length < 3 || STOP_WORDS.has(word.toLowerCase()));
      if (!isStop) {
        candidates.push({ start: m.index, end: m.index + word.length, word });
      }
    }

    if (!candidates.length) {
      return renderInlineMarkdown(line);
    }

    const maskFlags = fullBlind
      ? candidates.map(() => true)
      : candidates.map((_, idx) => seededFraction(seed, tokenIndex + idx) < ratio);
    // Ensure at least one keyword is masked on substantive lines
    if (!fullBlind && candidates.length >= 2 && !maskFlags.some(Boolean)) {
      const pick = Math.floor(seededFraction(seed, tokenIndex + 99) * candidates.length);
      maskFlags[pick] = true;
    }
    tokenIndex += candidates.length;

    candidates.forEach((cand, idx) => {
      if (cand.start > lastIdx) {
        out += renderInlineMarkdown(line.slice(lastIdx, cand.start));
      }
      if (maskFlags[idx]) {
        out += `<span class="occlude-mask" role="button" tabindex="0" aria-label="點擊顯示被遮擋字詞">${escapeHtml(cand.word)}</span>`;
      } else {
        out += renderInlineMarkdown(cand.word);
      }
      lastIdx = cand.end;
    });

    if (lastIdx < line.length) {
      out += renderInlineMarkdown(line.slice(lastIdx));
    }
    return out;
  };

  return lines.map(occludeLine).join('\n');
}

function getCardSizeClass(text) {
  const plain = String(text || '').trim();
  const hasMultiline = plain.includes('\n');
  if (!hasMultiline && plain.length <= 24) return 'size-short';
  if (plain.length <= 130 && (plain.match(/\n/g) || []).length <= 2) return 'size-medium';
  return 'size-long';
}

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function getAllDecks() {
  return [...state.githubDecks, ...state.localDecks];
}

function getActiveDeck() {
  const decks = getAllDecks();
  if (state.activeDeckId === ALL_DECKS_ID) {
    const allCards = decks.flatMap((d) => d.cards);
    return {
      id: ALL_DECKS_ID,
      title: '全部卡組',
      description: `共合併 ${decks.length} 份資料`,
      sourceCount: decks.length,
      format: 'ALL',
      source: 'virtual',
      sections: [],
      cards: allCards
    };
  }
  return decks.find((d) => d.id === state.activeDeckId) || decks[0] || null;
}

function getProgress(cardId) {
  return state.progressMap[cardId] || defaultCardProgress();
}

function updateCardProgress(cardId, nextProgress) {
  state.progressMap[cardId] = nextProgress;
  saveProgressMap(state.progressMap);
}

function getCurrentItem() {
  return state.queue.length > 0 ? state.queue[0] : null;
}

// ============================================================================
// Theme & Preference Application
// ============================================================================

function resolveTheme(mode) {
  if (mode === 'system') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark';
  }
  return mode === 'light' ? 'light' : 'dark';
}

function applySettingsToUI() {
  const s = state.settings;
  const effectiveTheme = resolveTheme(s.theme);
  els.root.setAttribute('data-theme', effectiveTheme);
  els.root.setAttribute('data-font', s.fontSize || 'normal');

  els.iconMoon.classList.toggle('hidden', effectiveTheme === 'dark');
  els.iconSun.classList.toggle('hidden', effectiveTheme !== 'dark');

  // Dynamic ambient wallpaper sync
  const wpMode = s.wallpaper || 'mist';
  updateWallpaper({ mode: wpMode, theme: effectiveTheme, isPaused: state.stealthActive });
  if (els.setWallpaper) els.setWallpaper.value = wpMode;
  if (els.popoverWallpaper) {
    els.popoverWallpaper.querySelectorAll('[data-wallpaper]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.wallpaper === wpMode);
    });
  }

  // Mode switcher & topbar toggle states
  if (els.btnModeStudy) {
    const inStudy = state.viewMode === 'study';
    els.btnModeStudy.classList.toggle('active', inStudy);
    els.btnModeStudy.setAttribute('aria-pressed', String(inStudy));
  }
  els.btnBio.classList.toggle('active', state.viewMode === 'bio');
  els.btnBio.setAttribute('aria-pressed', String(state.viewMode === 'bio'));
  els.btnMc.classList.toggle('active', state.viewMode === 'mc');
  els.btnMc.setAttribute('aria-pressed', String(state.viewMode === 'mc'));

  const typingOn = Boolean(s.typingMode);
  if (els.btnTypeToggle) {
    els.btnTypeToggle.classList.toggle('active', typingOn);
    els.btnTypeToggle.setAttribute('aria-pressed', String(typingOn));
  }
  if (els.btnTypeBack) {
    els.btnTypeBack.classList.toggle('active', typingOn);
    els.btnTypeBack.setAttribute('aria-pressed', String(typingOn));
  }
  if (els.setTypingMode) els.setTypingMode.checked = typingOn;
  if (els.btnTypingBlind) {
    els.btnTypingBlind.classList.toggle('active', Boolean(s.typingBlind));
  }

  const photoSmartOn = Boolean(s.photoAutoCrop || s.photoAdaptDark);
  if (els.setPhotoAutocrop) els.setPhotoAutocrop.checked = Boolean(s.photoAutoCrop);
  if (els.setPhotoAdaptDark) els.setPhotoAdaptDark.checked = Boolean(s.photoAdaptDark);
  if (els.btnBioPhotoAdapt) els.btnBioPhotoAdapt.classList.toggle('active', photoSmartOn);
  if (els.btnMcPhotoAdapt) els.btnMcPhotoAdapt.classList.toggle('active', photoSmartOn);

  els.btnOcclusion.classList.toggle('active', Boolean(s.answerOcclusion));
  els.btnOcclusion.setAttribute('aria-pressed', String(Boolean(s.answerOcclusion)));
  els.btnShuffle.classList.toggle('active', Boolean(s.shuffle));
  els.btnShuffle.setAttribute('aria-pressed', String(Boolean(s.shuffle)));
  els.btnReverse.classList.toggle('active', Boolean(s.reverseSides));
  els.btnReverse.setAttribute('aria-pressed', String(Boolean(s.reverseSides)));

  // Rating mode
  const isSrs = s.ratingMode === 'srs';
  els.ratingSimple.classList.toggle('hidden', isSrs);
  els.ratingSrs.classList.toggle('hidden', !isSrs);
  els.ratingPrompt.textContent = isSrs ? '你對這張卡片的熟悉程度？' : '知道答案嗎？';

  // Shortcuts strip
  els.shortcutsStrip.classList.toggle('hidden', !s.showShortcuts);

  // GitHub links
  const repoConfig = resolveRepoConfig(s);
  const uploadUrl = getGitHubUploadUrl(repoConfig);
  els.ghRepoLabel.textContent = `${repoConfig.owner}/${repoConfig.repo}`;
  els.ghFolderLabel.textContent = `/${repoConfig.folder}`;
  els.linkUploadGh.href = uploadUrl;
  els.guideUploadLink.href = uploadUrl;

  // Settings form values
  els.setTheme.value = s.theme;
  els.setRatingMode.value = s.ratingMode;
  els.setFontSize.value = s.fontSize;
  els.setOcclusion.checked = Boolean(s.answerOcclusion);
  els.setOcclusionFlash.checked = Boolean(s.occlusionAutoFlash);
  els.setOcclusionRandomFlash.checked = Boolean(s.occlusionRandomFlash);
  els.btnFlashOcclusion.classList.toggle('active', Boolean(s.occlusionAutoFlash));

  // Reader toolbar occlusion state
  const occOn = Boolean(s.answerOcclusion);
  const ratioPct = `${Math.round(Number(s.occlusionRatio ?? 0.38) * 100)}%`;
  els.btnReaderOcclusion.classList.toggle('active', occOn);
  els.btnReaderOcclusion.setAttribute('aria-pressed', String(occOn));
  els.btnReaderCycleRatio.classList.toggle('hidden', !occOn);
  els.btnReaderCycleRatio.textContent = ratioPct;
  els.btnReaderFlash.classList.toggle('hidden', !occOn);
  els.btnReaderFlash.classList.toggle('active', Boolean(s.occlusionAutoFlash));
  els.btnReaderReroll.classList.toggle('hidden', !occOn);
  els.btnReaderReveal.classList.toggle('hidden', !occOn);
  els.btnReader.classList.toggle('active', state.viewMode === 'reader');
  els.btnReader.setAttribute('aria-pressed', String(state.viewMode === 'reader'));

  // Re-adapt visible photos immediately when theme or photo settings change
  if (state.viewMode === 'bio') {
    renderBioStage();
  } else if (state.viewMode === 'mc') {
    renderMcStage();
  } else if (state.viewMode === 'study') {
    const cur = getCurrentItem();
    if (cur) renderCardPhoto(cur.card);
  }

  const fCount = String(s.occlusionFlashCount ?? '2');
  els.flashCountPresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fcount === fCount);
  });

  const formatSec = (ms) => {
    const sec = ms / 1000;
    return sec >= 10 || Number.isInteger(sec) ? `${sec}秒` : `${sec.toFixed(1)}秒`;
  };

  const fDur = Number(s.occlusionFlashDurationMs ?? 850);
  els.setFlashDuration.value = String(fDur);
  els.flashDurationVal.textContent = formatSec(fDur);
  els.flashDurationPresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.fdur) === fDur);
  });

  const fInt = Number(s.occlusionFlashIntervalMs ?? 1600);
  els.setFlashInterval.value = String(fInt);
  els.flashIntervalVal.textContent = formatSec(fInt);
  els.flashIntervalPresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.fint) === fInt);
  });
  els.setHideMastery.checked = Boolean(s.hideMastery);
  els.setShowAnswerDirectly.checked = Boolean(s.showAnswerDirectly);
  els.cardMetaDot.classList.toggle('hidden', Boolean(s.hideMastery));
  els.cardStatusLabel.classList.toggle('hidden', Boolean(s.hideMastery));
  els.setRequeue.checked = Boolean(s.requeueUnknown);
  els.setShortcuts.checked = Boolean(s.showShortcuts);
  els.setSpeechLang.value = s.speechLang;

  const rate = Number(s.speechRate) || 0.85;
  els.setSpeechRate.value = String(rate);
  els.speechRateVal.textContent = `${rate.toFixed(2).replace(/0$/, '')}x`;
  els.ratePresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.rate) - rate) < 0.03);
  });

  const pitch = Number(s.speechPitch) || 1.0;
  els.setSpeechPitch.value = String(pitch);
  els.speechPitchVal.textContent = pitch.toFixed(2);
  els.pitchPresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.pitch) - pitch) < 0.03);
  });

  const vol = Number(s.speechVolume ?? 1.0);
  els.setSpeechVolume.value = String(vol);
  els.speechVolumeVal.textContent = `${Math.round(vol * 100)}%`;

  els.setProtectBgAudio.checked = Boolean(s.protectBgAudio);
  const showTtsIcons = isTtsSupported() && !s.protectBgAudio;
  els.btnTtsFront.classList.toggle('hidden', !showTtsIcons);
  els.btnTtsBack.classList.toggle('hidden', !showTtsIcons);

  const pauseMs = Number(s.speechPauseMs ?? 380);
  els.pausePresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.pause) === pauseMs);
  });

  const ratio = Number(s.occlusionRatio ?? 0.38);
  els.occlusionRatioPresets.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.ratio) - ratio) < 0.03);
  });

  els.setAutoSpeakFront.checked = Boolean(s.autoSpeakFront);
  els.setAutoSpeakBack.checked = Boolean(s.autoSpeakBack);

  els.setGhOwner.value = s.githubOwner || repoConfig.owner;
  els.setGhRepo.value = s.githubRepo || repoConfig.repo;
  els.setGhBranch.value = s.githubBranch || repoConfig.branch;
  els.setGhFolder.value = s.githubFolder || repoConfig.folder;
  els.setGhToken.value = loadGithubToken();
}

function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  applySettingsToUI();
}

// ============================================================================
// Study Session Engine
// ============================================================================

function syncTopbarFiltersUI(deck) {
  // Study filter label & active state
  els.filterPickerLabel.textContent = FILTER_LABELS[state.studyFilter] || '全部卡片';
  els.popoverFilter.querySelectorAll('.popover-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.studyFilter);
  });

  // Chapter picker pill
  const sections = Array.isArray(deck?.sections) ? deck.sections : [];
  if (sections.length <= 1) {
    state.chapterFilter = 'all';
    els.btnChapterPicker.classList.add('hidden');
    return;
  }

  if (state.chapterFilter !== 'all' && !sections.includes(state.chapterFilter)) {
    state.chapterFilter = 'all';
  }

  els.chapterPickerLabel.textContent =
    state.chapterFilter === 'all'
      ? `全部章節 (${deck.cards.length})`
      : state.chapterFilter;
  els.btnChapterPicker.classList.remove('hidden');
}

function filterCards(cards, filterMode, chapterMode = 'all') {
  const now = Date.now();
  return cards.filter((card) => {
    if (chapterMode !== 'all' && card.section !== chapterMode) return false;
    const p = getProgress(card.id);
    if (filterMode === 'due') return isCardDue(p, now);
    if (filterMode === 'unmastered') return getCardStatus(p) !== 'mastered';
    if (filterMode === 'starred') return Boolean(p.starred);
    return true;
  });
}

function startSession({ customCards = null, forceShuffle = null, resumeCardId = '' } = {}) {
  stopSpeaking();
  const deck = getActiveDeck();
  if (!deck) {
    els.btnChapterPicker.classList.add('hidden');
    els.settingsActiveDeckSub.textContent = '目前尚無卡組';
    renderEmptyState('尚無記憶卡', '點擊右上角「設置」中的「新增 / 匯入卡組」，或在 GitHub 倉庫的 decks/ 資料夾加入檔案。', false);
    return;
  }

  const deckChanged = state.activeDeckId !== deck.id;
  state.activeDeckId = deck.id;
  if (deckChanged && !resumeCardId) {
    state.chapterFilter = 'all';
    updateSettings({ lastChapterFilter: 'all' });
  }
  if (state.settings.lastDeckId !== deck.id) {
    updateSettings({ lastDeckId: deck.id });
  }
  els.settingsActiveDeckSub.textContent = `目前卡組：${deck.title}（${deck.cards.length} 張）`;
  syncTopbarFiltersUI(deck);

  const baseCards = customCards || filterCards(deck.cards, state.studyFilter, state.chapterFilter);
  const shouldShuffle = forceShuffle !== null ? forceShuffle : state.settings.shuffle;
  const ordered = shouldShuffle ? shuffleArray(baseCards) : [...baseCards];

  let resumeIdx = -1;
  if (resumeCardId && !shouldShuffle) {
    resumeIdx = ordered.findIndex((c) => c.id === resumeCardId);
  }

  if (resumeIdx > 0) {
    state.prevStack = ordered.slice(0, resumeIdx).map((card) => ({ card, isRetry: false }));
    state.queue = ordered.slice(resumeIdx).map((card) => ({ card, isRetry: false }));
    state.completedIds = new Set(ordered.slice(0, resumeIdx).map((c) => c.id));
    state.viewedIds = new Set(ordered.slice(0, resumeIdx).map((c) => c.id));
  } else {
    state.prevStack = [];
    state.queue = ordered.map((card) => ({ card, isRetry: false }));
    state.completedIds = new Set();
    state.viewedIds = new Set();
  }

  state.sessionTotal = ordered.length;
  state.missedIds = new Set();
  state.firstSeenIds = new Set();
  state.firstTryKnownIds = new Set();
  state.isFlipped = false;
  state.hintRevealed = false;
  state.isAnimatingAdvance = false;
  state.undoStack = [];

  if (state.queue.length === 0) {
    const filterMessages = {
      due: ['今日到期卡片已全部完成', '太棒了！目前沒有到期的卡片，你可以切換為「全部卡片」繼續自由複習。'],
      unmastered: ['所有卡片都已熟記', '此卡組中沒有未熟卡片了，可以切換「全部卡片」重新溫習。'],
      starred: ['目前沒有星號標記的卡片', '在卡片右上角點一下星星（或按 S 鍵）即可收藏重點卡片。'],
      all: ['此卡組沒有卡片', '請檢查檔案格式或上傳新的記憶卡。']
    };
    const [title, sub] = filterMessages[state.studyFilter] || filterMessages.all;
    renderEmptyState(title, sub, state.studyFilter !== 'all' || state.chapterFilter !== 'all');
    updateProgressBar();
    return;
  }

  els.emptyStage.classList.add('hidden');
  els.completeStage.classList.add('hidden');
  els.studyStage.classList.remove('hidden');

  renderCurrentCard({ animateEnter: true, autoSpeak: state.settings.autoSpeakFront });
}

function renderEmptyState(title, subtitle, showAllBtn) {
  els.studyStage.classList.add('hidden');
  els.completeStage.classList.add('hidden');
  els.emptyStage.classList.remove('hidden');
  els.emptyTitle.textContent = title;
  els.emptySubtitle.textContent = subtitle;
  els.btnEmptyShowAll.classList.toggle('hidden', !showAllBtn);
}

function updateProgressBar() {
  const total = state.sessionTotal;
  const count = Math.max(state.completedIds.size, state.viewedIds.size);

  if (total === 0) {
    els.progressFill.style.width = '0%';
    els.progressCounter.textContent = '0 / 0';
    els.progressTrack.setAttribute('aria-valuenow', '0');
    return;
  }

  const isDone = state.queue.length === 0;
  const currentStep = isDone ? total : Math.min(Math.max(count, 1), total);
  const pct = Math.round((currentStep / total) * 100);

  els.progressFill.style.width = `${pct}%`;
  els.progressCounter.textContent = `${currentStep} / ${total}`;
  els.progressTrack.setAttribute('aria-valuenow', String(pct));
}

function stopOcclusionFlashLoop() {
  if (state.occlusionFlashTimer) {
    clearTimeout(state.occlusionFlashTimer);
    state.occlusionFlashTimer = null;
  }
  if (state.occlusionPeekTimer) {
    clearTimeout(state.occlusionPeekTimer);
    state.occlusionPeekTimer = null;
  }
  document.querySelectorAll('.occlude-mask.is-flashing').forEach((el) => {
    el.classList.remove('is-flashing');
  });
}

function getActiveFlashContainer() {
  return state.viewMode === 'reader' ? els.readerDocBody : els.cardBackContent;
}

function syncOcclusionFlashLoop() {
  stopOcclusionFlashLoop();
  const inStudyBack = state.viewMode === 'study' && state.isFlipped && !state.occlusionRevealedAll;
  const inReader = state.viewMode === 'reader' && !state.readerRevealedAll;
  const shouldRun =
    Boolean(state.settings.answerOcclusion) &&
    Boolean(state.settings.occlusionAutoFlash) &&
    (inStudyBack || inReader);
  if (!shouldRun) return;

  const scheduleCycle = (initialDelay = 300) => {
    state.occlusionFlashTimer = setTimeout(() => {
      const container = getActiveFlashContainer();
      const masks = Array.from(container?.querySelectorAll('.occlude-mask:not(.is-revealed)') || []);
      if (!masks.length) return;

      let targets = masks;
      const fCount = String(state.settings.occlusionFlashCount ?? '2');
      if (state.settings.occlusionRandomFlash && fCount !== 'all') {
        const count = fCount === 'half'
          ? Math.max(1, Math.ceil(masks.length / 2))
          : Math.min(masks.length, Math.max(1, Number(fCount) || 2));
        const picked = new Set();
        while (picked.size < count && picked.size < masks.length) {
          picked.add(masks[Math.floor(Math.random() * masks.length)]);
        }
        targets = Array.from(picked);
      }

      const durationMs = Math.max(300, Number(state.settings.occlusionFlashDurationMs ?? 850));
      const intervalMs = Math.max(400, Number(state.settings.occlusionFlashIntervalMs ?? 1600));

      targets.forEach((el) => el.classList.add('is-flashing'));
      state.occlusionPeekTimer = setTimeout(() => {
        targets.forEach((el) => el.classList.remove('is-flashing'));
        scheduleCycle(intervalMs);
      }, durationMs);
    }, initialDelay);
  };

  scheduleCycle(300);
}

function renderAnswerFaceOnly(card) {
  const reversed = state.settings.reverseSides;
  const backText = reversed ? card.front : card.back;
  const occlusionOn = Boolean(state.settings.answerOcclusion);

  els.occlusionBar.classList.toggle('hidden', !occlusionOn);
  els.cardBackContent.className = `card-content ${getCardSizeClass(backText)}`;

  const ratio = Number(state.settings.occlusionRatio ?? 0.38);
  els.btnCycleOcclusion.textContent = `${Math.round(ratio * 100)}%`;

  if (occlusionOn) {
    els.cardBackContent.innerHTML = renderAnswerWithOcclusion(
      backText,
      state.occlusionSeed,
      ratio,
      state.occlusionRevealedAll
    );
    els.backFlipPrompt.textContent = state.occlusionRevealedAll
      ? '點擊翻回問題 · 選擇下方按鈕繼續'
      : '點擊遮擋方塊揭曉字詞 · 點空白處翻回問題';
  } else {
    els.cardBackContent.innerHTML = renderCardMarkdown(backText);
    els.backFlipPrompt.textContent = '點擊翻回問題 · 選擇下方按鈕繼續';
  }

  syncOcclusionFlashLoop();
}

function renderReaderView() {
  const deck = getActiveDeck();
  if (!deck) {
    els.readerTitle.textContent = '尚未載入卡組 / .docx';
    els.readerMeta.textContent = '0 題';
    els.readerDocBody.innerHTML = '<p class="helper-note">請點擊上方「開啟本機 .docx」或於設置選擇卡組。</p>';
    return;
  }

  const query = state.readerSearch.trim().toLowerCase();
  const scoped = deck.cards.filter((c) => {
    if (state.chapterFilter !== 'all' && c.section !== state.chapterFilter) return false;
    if (query) {
      const hay = `${c.section || ''}\n${c.front}\n${c.back}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  // Group into chapters preserving order
  const groups = [];
  const groupMap = new Map();
  for (const card of scoped) {
    const key = card.section || deck.title;
    if (!groupMap.has(key)) {
      const grp = { title: key, cards: [] };
      groupMap.set(key, grp);
      groups.push(grp);
    }
    groupMap.get(key).cards.push(card);
  }

  els.readerTitle.textContent = deck.title;
  els.readerMeta.textContent = `${groups.length} 個章節 · ${scoped.length} 題`;
  els.btnReaderReveal.textContent = state.readerRevealedAll ? '恢復遮擋' : '全部顯示';

  if (!groups.length) {
    els.readerDocBody.innerHTML = '<p class="helper-note">找不到符合搜尋條件的題目。</p>';
    stopOcclusionFlashLoop();
    return;
  }

  const occOn = Boolean(state.settings.answerOcclusion);
  const ratio = Number(state.settings.occlusionRatio ?? 0.38);
  const reversed = Boolean(state.settings.reverseSides);

  els.readerDocBody.innerHTML = groups
    .map((grp) => {
      const rowsHtml = grp.cards
        .map((card, idx) => {
          const qText = reversed ? card.back : card.front;
          const aText = reversed ? card.front : card.back;
          const cardSeed = (state.readerSeed + card.id.length * 97 + idx * 31) >>> 0;
          const answerHtml = occOn
            ? renderAnswerWithOcclusion(aText, cardSeed, ratio, state.readerRevealedAll)
            : renderCardMarkdown(aText);
          return `
            <div class="reader-row">
              <div class="reader-cell reader-cell-q">
                <div>${renderCardMarkdown(qText)}</div>
                <div class="reader-row-tools">
                  <button class="card-mini-btn" data-reader-study="${escapeHtml(card.id)}" type="button">從這題背 ↗</button>
                </div>
              </div>
              <div class="reader-cell reader-cell-a">${answerHtml}</div>
            </div>
          `;
        })
        .join('');

      return `
        <article class="reader-chapter">
          <div class="reader-chapter-head">
            <h2 class="reader-chapter-title">${escapeHtml(grp.title)}</h2>
            <span class="reader-chapter-count">${grp.cards.length} 題</span>
          </div>
          <div class="reader-table">${rowsHtml}</div>
        </article>
      `;
    })
    .join('');

  syncOcclusionFlashLoop();
}

function enterReaderMode() {
  stopSpeaking();
  state.viewMode = 'reader';
  state.readerRevealedAll = false;
  els.studyStage.classList.add('hidden');
  els.completeStage.classList.add('hidden');
  els.emptyStage.classList.add('hidden');
  els.bioStage.classList.add('hidden');
  els.mcStage.classList.add('hidden');
  els.btnBio.setAttribute('aria-pressed', 'false');
  els.btnBio.classList.remove('active');
  els.btnMc.setAttribute('aria-pressed', 'false');
  els.btnMc.classList.remove('active');
  els.readerStage.classList.remove('hidden');
  applySettingsToUI();
  renderReaderView();
}

function exitReaderMode({ cardId = '' } = {}) {
  stopOcclusionFlashLoop();
  state.viewMode = 'study';
  els.readerStage.classList.add('hidden');
  applySettingsToUI();
  if (cardId) {
    jumpToCardInSession(cardId);
  } else {
    startSession({ resumeCardId: state.settings.lastCardId || '' });
  }
}

function renderStealthCard() {
  if (!state.stealthActive) return;
  const item = getCurrentItem();
  els.stealthOverlay.dataset.corner = state.settings.stealthCorner || 'bottom-right';

  if (!item) {
    els.stealthCounter.textContent = '完成';
    els.stealthSideTag.textContent = '本輪完成';
    els.stealthText.textContent = '已完成本輪所有卡片，按「退出」返回。';
    return;
  }

  const total = state.sessionTotal;
  const currentStep = Math.min(state.completedIds.size + 1, total);
  els.stealthCounter.textContent = `${currentStep} / ${total}`;

  const reversed = state.settings.reverseSides;
  const showingBack = state.isFlipped;
  const text = showingBack
    ? (reversed ? item.card.front : item.card.back)
    : (reversed ? item.card.back : item.card.front);

  els.stealthSideTag.textContent = showingBack ? '答案（點此翻回）' : '問題（點此翻看答案）';
  if (showingBack && state.settings.answerOcclusion) {
    els.stealthText.innerHTML = renderAnswerWithOcclusion(
      text,
      state.occlusionSeed,
      Number(state.settings.occlusionRatio ?? 0.38),
      state.occlusionRevealedAll
    );
  } else {
    els.stealthText.innerHTML = renderCardMarkdown(text);
  }
}

function enterStealthMode() {
  stopSpeaking();
  if (state.viewMode === 'reader') {
    exitReaderMode();
  }
  state.stealthActive = true;
  updateWallpaper({ isPaused: true });
  els.stealthOverlay.classList.remove('hidden');
  els.btnStealth.classList.add('active');
  els.btnStealth.setAttribute('aria-pressed', 'true');
  renderStealthCard();
}

function exitStealthMode() {
  state.stealthActive = false;
  updateWallpaper({ isPaused: false });
  els.stealthOverlay.classList.add('hidden');
  els.btnStealth.classList.remove('active');
  els.btnStealth.setAttribute('aria-pressed', 'false');
}

async function renderCardPhoto(card) {
  if (!card) return;
  const seq = ++state.photoRenderSeq;
  const rawPhoto = card.image || (await getCardPhoto(card.id));
  if (seq !== state.photoRenderSeq) return;

  if (!rawPhoto) {
    els.cardFrontPhotoWrap.classList.add('hidden');
    els.cardBackPhotoWrap.classList.add('hidden');
    els.cardFrontPhoto.removeAttribute('src');
    els.cardBackPhoto.removeAttribute('src');
    return;
  }

  const theme = resolveTheme(state.settings.theme);
  const { url } = await processAdaptivePhoto(rawPhoto, {
    theme,
    autoCrop: Boolean(state.settings.photoAutoCrop),
    adaptDark: Boolean(state.settings.photoAdaptDark)
  });
  if (seq !== state.photoRenderSeq) return;

  els.cardFrontPhoto.src = url;
  els.cardBackPhoto.src = url;
  els.cardFrontPhotoWrap.classList.remove('hidden');
  els.cardBackPhotoWrap.classList.remove('hidden');
}

function refreshTypingProgress() {
  const target = state.typingTarget || '';
  const typed = els.typingInput.value || '';
  const blind = Boolean(state.settings.typingBlind);
  const res = evaluateTyping(target, typed, { blind });

  els.typingGuide.innerHTML = res.html;
  els.typingPanel.classList.toggle('is-complete', res.completed);
  if (res.completed) {
    els.typingStatus.textContent = `✓ 完成跟打 · ${res.total} 字 (${res.accuracy}%) — 按 Enter 下一張`;
  } else {
    els.typingStatus.textContent = `${blind ? '默寫' : '跟打'} · ${res.typedLen} / ${res.total} (${res.accuracy}%)`;
  }
  return res;
}

function syncTypingPanel(card, { focusInput = false } = {}) {
  const enabled = Boolean(state.settings.typingMode);
  els.btnTypeBack.classList.toggle('active', enabled);
  els.btnTypeBack.setAttribute('aria-pressed', String(enabled));
  if (els.btnTypeToggle) {
    els.btnTypeToggle.classList.toggle('active', enabled);
    els.btnTypeToggle.setAttribute('aria-pressed', String(enabled));
  }

  if (!enabled || !card) {
    els.typingPanel.classList.add('hidden');
    state.typingTarget = '';
    return;
  }

  const reversed = state.settings.reverseSides;
  const answerRaw = reversed ? card.front : card.back;
  state.typingTarget = extractTypableText(answerRaw);
  els.typingInput.value = '';
  els.typingPanel.classList.remove('hidden');
  refreshTypingProgress();

  if (focusInput && state.isFlipped) {
    setTimeout(() => els.typingInput.focus(), 60);
  }
}

function renderCurrentCard({ animateEnter = false, autoSpeak = false } = {}) {
  const item = getCurrentItem();
  if (item) {
    state.viewedIds.add(item.card.id);
  }
  updateProgressBar();

  if (!item) {
    renderCompleteScreen();
    return;
  }

  const { card, isRetry } = item;
  if (state.settings.lastCardId !== card.id) {
    state.settings.lastCardId = card.id;
    saveSettings(state.settings);
  }
  const progress = getProgress(card.id);
  const reversed = state.settings.reverseSides;
  const frontText = reversed ? card.back : card.front;

  // Deterministic occlusion seed per card appearance
  state.occlusionSeed = (card.id.length * 131 + state.completedIds.size * 17 + (isRetry ? 99 : 1)) >>> 0;
  state.occlusionRevealedAll = false;

  // Source chip & status above card
  const activeDeck = getActiveDeck();
  if (activeDeck && activeDeck.id === ALL_DECKS_ID) {
    els.sourceLabel.textContent = `${activeDeck.sourceCount} 份資料 · ${card.deckTitle || ''}`;
  } else if (card.section) {
    els.sourceLabel.textContent = card.section;
  } else if (activeDeck) {
    els.sourceLabel.textContent = activeDeck.title;
  } else {
    els.sourceLabel.textContent = '1 份資料';
  }

  const statusMap = { new: '新卡片', learning: '學習中', mastered: '已熟記' };
  els.cardStatusLabel.textContent = statusMap[getCardStatus(progress)];
  els.cardMetaDot.classList.toggle('hidden', Boolean(state.settings.hideMastery));
  els.cardStatusLabel.classList.toggle('hidden', Boolean(state.settings.hideMastery));
  els.retryBadge.classList.toggle('hidden', !isRetry);
  els.btnUndo.classList.toggle('hidden', state.undoStack.length === 0);
  els.btnPrevCard.disabled = state.prevStack.length === 0;
  els.btnNextCard.disabled = state.queue.length <= 1;

  // Side labels
  els.frontSideLabel.textContent = reversed ? '答案（反轉）' : '問題';
  els.backSideLabel.textContent = reversed ? '問題（反轉）' : '答案';

  // Tags
  const tagsHtml = (card.tags || [])
    .slice(0, 3)
    .map((t) => `<span class="card-tag">${escapeHtml(t)}</span>`)
    .join('');
  els.frontTags.innerHTML = tagsHtml;
  els.backTags.innerHTML = tagsHtml;

  // Star state
  const starred = Boolean(progress.starred);
  for (const btn of [els.btnStarFront, els.btnStarBack]) {
    btn.classList.toggle('starred', starred);
    btn.setAttribute('aria-pressed', String(starred));
  }

  // Front & Back content
  els.cardFrontContent.className = `card-content ${getCardSizeClass(frontText)}`;
  els.cardFrontContent.innerHTML = renderCardMarkdown(frontText);
  els.cardFrontTranslation.classList.add('hidden');
  els.cardFrontTranslation.textContent = '';
  els.cardBackTranslation.classList.add('hidden');
  els.cardBackTranslation.textContent = '';
  els.btnTranslateFront.setAttribute('aria-pressed', 'false');
  els.btnTranslateBack.setAttribute('aria-pressed', 'false');

  if (frontText) {
    const qLabel = reversed ? '答案面' : '問題';
    els.cardBackQuestion.innerHTML = `<span class="card-back-question-label">${qLabel}</span>${renderCardMarkdown(frontText)}`;
    els.cardBackQuestion.classList.remove('hidden');
  } else {
    els.cardBackQuestion.classList.add('hidden');
  }

  renderAnswerFaceOnly(card);
  renderCardPhoto(card);

  // Hint handling
  state.hintRevealed = false;
  if (card.hint) {
    els.cardHintWrap.classList.remove('hidden');
    els.btnHint.classList.remove('hidden');
    els.cardHintText.classList.add('hidden');
    els.cardHintText.textContent = card.hint;

    els.cardBackHint.classList.remove('hidden');
    els.cardBackHint.textContent = `提示：${card.hint}`;
  } else {
    els.cardHintWrap.classList.add('hidden');
    els.cardBackHint.classList.add('hidden');
  }

  // Open directly to answer side if showAnswerDirectly OR typingMode is active
  state.isFlipped = Boolean(state.settings.showAnswerDirectly || state.settings.typingMode);
  els.cardScene.classList.remove('card-exit-left', 'card-exit-right', 'card-enter');
  els.flashcard.classList.add('is-resetting');
  els.flashcard.classList.toggle('is-flipped', state.isFlipped);
  els.flashcard.style.transform = '';
  els.flashcard.setAttribute('aria-pressed', String(state.isFlipped));
  void els.flashcard.offsetWidth;
  els.flashcard.classList.remove('is-resetting');

  syncTypingPanel(card, { focusInput: Boolean(state.settings.typingMode) });

  if (animateEnter) {
    els.cardScene.classList.add('card-enter');
  }

  // SRS 4-button dynamic interval labels
  els.srsInt1.textContent = previewIntervalLabel(progress, 1);
  els.srsInt2.textContent = previewIntervalLabel(progress, 2);
  els.srsInt3.textContent = previewIntervalLabel(progress, 3);
  els.srsInt4.textContent = previewIntervalLabel(progress, 4);

  // TTS button visibility
  const showTts = isTtsSupported() && !state.settings.protectBgAudio;
  els.btnTtsFront.classList.toggle('hidden', !showTts);
  els.btnTtsBack.classList.toggle('hidden', !showTts);

  if (autoSpeak && showTts) {
    speakCurrentSide(false);
  }
  renderStealthCard();
}

function flipCard() {
  if (state.isAnimatingAdvance || !getCurrentItem()) return;
  stopSpeaking();
  state.isFlipped = !state.isFlipped;
  els.flashcard.classList.toggle('is-flipped', state.isFlipped);
  els.flashcard.setAttribute('aria-pressed', String(state.isFlipped));
  syncOcclusionFlashLoop();
  renderStealthCard();

  if (state.isFlipped && state.settings.typingMode) {
    setTimeout(() => els.typingInput.focus(), 60);
  }

  if (state.isFlipped && state.settings.autoSpeakBack && isTtsSupported() && !state.settings.protectBgAudio) {
    speakCurrentSide(false);
  }
}

function revealHint() {
  const item = getCurrentItem();
  if (!item || !item.card.hint || state.isFlipped) return;
  state.hintRevealed = true;
  els.btnHint.classList.add('hidden');
  els.cardHintText.classList.remove('hidden');
}

function speakCurrentSide(manualTrigger = true) {
  if (state.settings.protectBgAudio) {
    if (manualTrigger) {
      showToast('已開啟「聽歌保護模式」，不會發聲中斷背景音樂', 2000);
    }
    return;
  }
  const item = getCurrentItem();
  if (!item || !isTtsSupported()) return;
  const reversed = state.settings.reverseSides;
  const showingBack = state.isFlipped;
  const text = showingBack
    ? (reversed ? item.card.front : item.card.back)
    : (reversed ? item.card.back : item.card.front);
  const activeBtn = showingBack ? els.btnTtsBack : els.btnTtsFront;

  speakText(text, {
    lang: state.settings.speechLang,
    rate: state.settings.speechRate,
    pitch: state.settings.speechPitch,
    pauseMs: state.settings.speechPauseMs,
    volume: state.settings.speechVolume,
    onStateChange: (speaking) => {
      els.btnTtsFront.classList.remove('is-speaking');
      els.btnTtsBack.classList.remove('is-speaking');
      if (speaking) activeBtn.classList.add('is-speaking');
    }
  });
}

function toggleStar(cardId = null) {
  const targetId = cardId || getCurrentItem()?.card.id;
  if (!targetId) return;
  const prev = getProgress(targetId);
  const next = { ...prev, starred: !prev.starred };
  updateCardProgress(targetId, next);

  if (getCurrentItem()?.card.id === targetId) {
    for (const btn of [els.btnStarFront, els.btnStarBack]) {
      btn.classList.toggle('starred', next.starred);
      btn.setAttribute('aria-pressed', String(next.starred));
    }
  }
  showToast(next.starred ? '已加入星號標記' : '已取消星號標記', 1500);
}

function rateCurrentCard(rating) {
  const item = getCurrentItem();
  if (!item || state.isAnimatingAdvance) return;

  stopSpeaking();
  const { card } = item;
  const prevProgress = getProgress(card.id);

  state.undoStack.push({
    queue: state.queue.map((q) => ({ ...q })),
    completedIds: new Set(state.completedIds),
    missedIds: new Set(state.missedIds),
    firstSeenIds: new Set(state.firstSeenIds),
    firstTryKnownIds: new Set(state.firstTryKnownIds),
    cardId: card.id,
    prevProgress: { ...prevProgress }
  });
  if (state.undoStack.length > 30) state.undoStack.shift();

  if (!state.firstSeenIds.has(card.id)) {
    state.firstSeenIds.add(card.id);
    if (rating >= 2) {
      state.firstTryKnownIds.add(card.id);
    }
  }

  const nextProgress = scheduleReview(prevProgress, rating);
  updateCardProgress(card.id, nextProgress);
  recordReviewActivity(1);

  state.queue.shift();
  const isUnknown = rating <= 1;

  if (isUnknown) {
    state.missedIds.add(card.id);
    if (state.settings.requeueUnknown) {
      const insertIdx = Math.min(3, state.queue.length);
      state.queue.splice(insertIdx, 0, { card, isRetry: true });
      showToast('已排入稍後重考', 1300);
    } else {
      state.completedIds.add(card.id);
    }
  } else {
    state.completedIds.add(card.id);
  }

  state.isAnimatingAdvance = true;
  els.cardScene.classList.remove('card-enter');
  els.cardScene.classList.add(isUnknown ? 'card-exit-left' : 'card-exit-right');

  setTimeout(() => {
    state.isAnimatingAdvance = false;
    renderCurrentCard({ animateEnter: true, autoSpeak: state.settings.autoSpeakFront });
  }, 175);
}

function undoLastRating() {
  if (!state.undoStack.length || state.isAnimatingAdvance) return;
  stopSpeaking();
  const snap = state.undoStack.pop();
  state.queue = snap.queue;
  state.completedIds = snap.completedIds;
  state.missedIds = snap.missedIds;
  state.firstSeenIds = snap.firstSeenIds;
  state.firstTryKnownIds = snap.firstTryKnownIds;
  updateCardProgress(snap.cardId, snap.prevProgress);

  els.completeStage.classList.add('hidden');
  els.emptyStage.classList.add('hidden');
  els.studyStage.classList.remove('hidden');

  renderCurrentCard({ animateEnter: true });
  showToast('已復原上一步', 1400);
}

function goPrevCard() {
  if (!state.prevStack.length || state.isAnimatingAdvance) return;
  stopSpeaking();
  const prevItem = state.prevStack.pop();
  state.queue.unshift(prevItem);
  renderCurrentCard({ animateEnter: true, autoSpeak: state.settings.autoSpeakFront });
}

function goNextCard() {
  if (state.queue.length <= 1 || state.isAnimatingAdvance) return;
  stopSpeaking();
  const current = state.queue.shift();
  if (current) {
    state.prevStack.push(current);
    if (state.prevStack.length > 100) state.prevStack.shift();
  }
  renderCurrentCard({ animateEnter: true, autoSpeak: state.settings.autoSpeakFront });
}

function renderCompleteScreen() {
  els.studyStage.classList.add('hidden');
  els.emptyStage.classList.add('hidden');
  els.completeStage.classList.remove('hidden');
  updateProgressBar();

  const total = state.sessionTotal;
  const firstKnown = state.firstTryKnownIds.size;
  const accuracy = total > 0 ? Math.round((firstKnown / total) * 100) : 100;
  const missedCount = state.missedIds.size;
  const streak = computeStreak();

  const deck = getActiveDeck();
  els.completeTitle.textContent = '本輪完成';
  els.completeSubtitle.textContent = deck ? `已完成「${deck.title}」本輪主動回想練習` : '本輪學習完成';

  els.statTotal.textContent = String(total);
  els.statAccuracy.textContent = `${accuracy}%`;
  els.statMissed.textContent = String(missedCount);
  els.statStreak.textContent = String(streak);

  if (missedCount > 0) {
    els.btnReviewMissed.classList.remove('hidden');
    els.btnReviewMissed.textContent = `只複習不知道的卡片 (${missedCount} 張)`;
  } else {
    els.btnReviewMissed.classList.add('hidden');
  }
}

// ============================================================================
// Overlays & Popovers
// ============================================================================

function formatTimer(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function playTimerChime() {
  if (state.settings.protectBgAudio) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [523.25, 659.25].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + i * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.16);
      osc.stop(ctx.currentTime + i * 0.16 + 0.38);
    });
  } catch {
    // ignore audio restrictions
  }
}

function renderTimerUI() {
  const t = state.timer;
  const active = t.running || t.paused;
  els.btnTimer.classList.toggle('is-running', t.running && !t.paused);
  els.btnTimer.classList.toggle('is-paused', t.paused);
  els.timerLabel.textContent = active ? formatTimer(t.remainingSec) : '計時';

  els.timerDivider.classList.toggle('hidden', !active);
  els.btnTimerPause.classList.toggle('hidden', !active);
  els.btnTimerStop.classList.toggle('hidden', !active);
  els.btnTimerPause.textContent = t.paused ? '繼續計時' : '暫停計時';

  els.btnTimerAutoNext.classList.toggle('active', Boolean(state.settings.timerAutoNext));
  els.btnTimerAutoNext.setAttribute('aria-checked', String(Boolean(state.settings.timerAutoNext)));

  const activeMin = active ? Math.round(t.durationSec / 60) : 0;
  els.popoverTimer.querySelectorAll('[data-timer-min]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.timerMin) === activeMin);
  });
}

function stopTimer() {
  if (state.timer.intervalId) {
    clearInterval(state.timer.intervalId);
    state.timer.intervalId = null;
  }
  state.timer.running = false;
  state.timer.paused = false;
  state.timer.durationSec = 0;
  state.timer.remainingSec = 0;
  renderTimerUI();
}

function startTimer(minutes) {
  stopTimer();
  const totalSec = Math.max(1, Math.round(minutes * 60));
  state.timer.durationSec = totalSec;
  state.timer.remainingSec = totalSec;
  state.timer.running = true;
  state.timer.paused = false;

  state.timer.intervalId = setInterval(() => {
    if (state.timer.paused) return;
    state.timer.remainingSec -= 1;
    if (state.timer.remainingSec <= 0) {
      const doneMin = Math.round(state.timer.durationSec / 60);
      const autoNext = Boolean(state.settings.timerAutoNext);
      stopTimer();
      playTimerChime();
      if (autoNext && state.viewMode === 'study' && state.queue.length > 1) {
        goNextCard();
        startTimer(doneMin);
        showToast(`${doneMin} 分鐘結束，已自動切換下一張`, 2400);
      } else {
        showToast(`${doneMin} 分鐘專注計時結束！`, 4000);
      }
      return;
    }
    renderTimerUI();
  }, 1000);

  renderTimerUI();
  showToast(`已開始 ${minutes} 分鐘專注計時`, 1600);
}

function toggleTimerPause() {
  if (!state.timer.running && !state.timer.paused) return;
  state.timer.paused = !state.timer.paused;
  renderTimerUI();
}

function closeFilterPopover() {
  els.popoverFilter.classList.add('hidden');
  els.btnFilterPicker.setAttribute('aria-expanded', 'false');
}

function closeTimerPopover() {
  els.popoverTimer.classList.add('hidden');
  els.btnTimer.setAttribute('aria-expanded', 'false');
}

function closeToolsPopover() {
  if (!els.popoverTools) return;
  els.popoverTools.classList.add('hidden');
  els.btnTools.setAttribute('aria-expanded', 'false');
}

function closeWallpaperPopover() {
  if (!els.popoverWallpaper) return;
  els.popoverWallpaper.classList.add('hidden');
  els.btnWallpaper.setAttribute('aria-expanded', 'false');
}

function closeAllPopovers() {
  closeFilterPopover();
  closeTimerPopover();
  closeToolsPopover();
  closeWallpaperPopover();
}

function openOverlay(el) {
  closeOverlays();
  closeAllPopovers();
  state.activeOverlay = el;
  els.backdrop.classList.remove('hidden');
  el.classList.remove('hidden');
}

function closeOverlays() {
  for (const el of [
    els.modalChapters,
    els.drawerBrowse,
    els.modalCreator,
    els.modalMcAdd,
    els.modalSettings,
    els.modalShortcuts
  ]) {
    if (el) el.classList.add('hidden');
  }
  els.backdrop.classList.add('hidden');
  state.activeOverlay = null;
}

function switchSettingsTab(tabName = 'decks') {
  state.settingsTab = tabName;
  els.settingsTabs.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.stab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  els.modalSettings.querySelectorAll('.stab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.spanel !== tabName);
  });
  if (tabName === 'decks') renderDeckListInSettings();
  if (tabName === 'stats') renderStatsInSettings();
}

function openSettings(tabName = 'decks') {
  switchSettingsTab(tabName);
  applySettingsToUI();
  openOverlay(els.modalSettings);
}

// ============================================================================
// In-Page Chapter Picker Modal
// ============================================================================

function renderChapterModal() {
  const deck = getActiveDeck();
  if (!deck) return;
  const sections = deck.sections || [];
  els.chaptersModalSubtitle.textContent = `${deck.title} · 共 ${sections.length} 個章節`;

  const query = state.chapterSearch.trim().toLowerCase();
  const counts = new Map();
  const masteredCounts = new Map();

  for (const c of deck.cards) {
    if (!c.section) continue;
    counts.set(c.section, (counts.get(c.section) || 0) + 1);
    if (getCardStatus(getProgress(c.id)) === 'mastered') {
      masteredCounts.set(c.section, (masteredCounts.get(c.section) || 0) + 1);
    }
  }

  let totalMastered = 0;
  for (const c of deck.cards) {
    if (getCardStatus(getProgress(c.id)) === 'mastered') totalMastered += 1;
  }

  const items = [];
  if (!query || '全部章節 all'.includes(query)) {
    const pct = deck.cards.length ? Math.round((totalMastered / deck.cards.length) * 100) : 0;
    items.push(`
      <button class="chapter-item ${state.chapterFilter === 'all' ? 'active' : ''}" data-pick-chapter="all" type="button">
        <div class="chapter-item-top">
          <span class="chapter-item-title">全部章節</span>
          <span class="chapter-item-count">${deck.cards.length} 張</span>
        </div>
        <div class="chapter-item-meta">
          <span>已熟記 ${totalMastered} / ${deck.cards.length}</span>
          <span>${pct}%</span>
        </div>
        <div class="deck-mini-bar"><div class="deck-mini-fill" style="width:${pct}%"></div></div>
      </button>
    `);
  }

  for (const sec of sections) {
    if (query && !sec.toLowerCase().includes(query)) continue;
    const total = counts.get(sec) || 0;
    const mastered = masteredCounts.get(sec) || 0;
    const pct = total ? Math.round((mastered / total) * 100) : 0;
    const active = state.chapterFilter === sec;
    items.push(`
      <button class="chapter-item ${active ? 'active' : ''}" data-pick-chapter="${escapeHtml(sec)}" type="button">
        <div class="chapter-item-top">
          <span class="chapter-item-title">${escapeHtml(sec)}</span>
          <span class="chapter-item-count">${total} 張</span>
        </div>
        <div class="chapter-item-meta">
          <span>已熟記 ${mastered} / ${total}</span>
          <span>${pct}%</span>
        </div>
        <div class="deck-mini-bar"><div class="deck-mini-fill" style="width:${pct}%"></div></div>
      </button>
    `);
  }

  els.chapterList.innerHTML = items.length
    ? items.join('')
    : '<p class="helper-note">找不到符合的章節名稱。</p>';
}

// ============================================================================
// Decks & GitHub Sync (Inside Unified Settings Modal)
// ============================================================================

function renderDeckListInSettings() {
  const decks = getAllDecks();
  const now = Date.now();
  els.btnStudyAllDecks.classList.toggle('active', state.activeDeckId === ALL_DECKS_ID);

  if (!decks.length) {
    els.deckList.innerHTML = `<p class="helper-note">目前尚未載入任何卡組。按上方「同步 GitHub」或「新增 / 匯入卡組」。</p>`;
    return;
  }

  els.deckList.innerHTML = decks
    .map((deck) => {
      const total = deck.cards.length;
      let mastered = 0;
      let due = 0;
      for (const c of deck.cards) {
        const p = getProgress(c.id);
        if (getCardStatus(p) === 'mastered') mastered += 1;
        if (isCardDue(p, now)) due += 1;
      }
      const pct = total ? Math.round((mastered / total) * 100) : 0;
      const isActive = deck.id === state.activeDeckId;
      const isLocal = deck.source === 'local';
      const catBadge = deck.category ? `<span class="format-badge">${escapeHtml(deck.category)}</span>` : '';
      const sourceBadge = isLocal
        ? `<span class="format-badge">本機</span>`
        : `<span class="format-badge">${escapeHtml(deck.format)}</span>`;
      const deleteBtn = isLocal
        ? `<button class="deck-delete-btn" data-delete-deck="${escapeHtml(deck.id)}" type="button" title="刪除此本機卡組">刪除</button>`
        : '';

      return `
        <div class="deck-item ${isActive ? 'active' : ''}" data-select-deck="${escapeHtml(deck.id)}" role="listitem" tabindex="0">
          <div class="deck-item-top">
            <span class="deck-item-title">${escapeHtml(deck.title)}</span>
            <div class="deck-item-badges">
              ${catBadge}
              ${sourceBadge}
              ${deleteBtn}
            </div>
          </div>
          <div class="deck-item-meta">
            <span>${total} 張 · 到期 ${due}</span>
            <span>已熟記 ${mastered}/${total}</span>
          </div>
          <div class="deck-mini-bar">
            <div class="deck-mini-fill" style="width: ${pct}%"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

async function syncFromGitHub({ silent = false } = {}) {
  const config = resolveRepoConfig(state.settings);
  const token = loadGithubToken();
  els.btnSyncGh.classList.add('is-loading');
  els.btnSyncGh.disabled = true;

  try {
    const decks = await syncDecksFromGitHubApi(config, token);
    state.githubDecks = decks;
    if (!state.activeDeckId || !getAllDecks().some((d) => d.id === state.activeDeckId)) {
      state.activeDeckId = decks[0]?.id || state.localDecks[0]?.id || '';
    }
    renderDeckListInSettings();
    startSession();
    if (!silent) {
      showToast(`已從 GitHub 同步 ${decks.length} 份卡組`);
    }
  } catch (err) {
    if (!silent) {
      showToast(err.message || 'GitHub 同步失敗', 3400);
    }
  } finally {
    els.btnSyncGh.classList.remove('is-loading');
    els.btnSyncGh.disabled = false;
  }
}

async function initialLoadDecks() {
  const savedLocal = loadLocalDecks();
  state.localDecks = savedLocal.map((d) => hydrateDeck({ ...d, source: 'local' }));

  const config = resolveRepoConfig(state.settings);
  let loaded = [];
  try {
    loaded = await loadDecksFromManifest(config.folder);
  } catch {
    try {
      loaded = await syncDecksFromGitHubApi(config, loadGithubToken());
    } catch {
      loaded = [];
    }
  }
  state.githubDecks = loaded;

  const all = getAllDecks();
  const preferred = state.settings.lastDeckId;
  if (preferred === ALL_DECKS_ID && all.length > 0) {
    state.activeDeckId = ALL_DECKS_ID;
  } else if (preferred && all.some((d) => d.id === preferred)) {
    state.activeDeckId = preferred;
  } else {
    state.activeDeckId = all[0]?.id || '';
  }

  state.studyFilter = state.settings.lastStudyFilter || 'all';
  state.chapterFilter = state.settings.lastChapterFilter || 'all';

  renderDeckListInSettings();
  startSession({ resumeCardId: state.settings.lastCardId || '' });
}

// ============================================================================
// Card Browser Drawer
// ============================================================================

function renderBrowseDrawer() {
  const deck = getActiveDeck();
  if (!deck) {
    els.browseSummary.textContent = '0 張卡片';
    els.browseList.innerHTML = '';
    return;
  }

  const query = state.browseSearch.trim().toLowerCase();
  const filtered = deck.cards.filter((card) => {
    if (state.chapterFilter !== 'all' && card.section !== state.chapterFilter) return false;
    const p = getProgress(card.id);
    const st = getCardStatus(p);
    if (state.browseFilter === 'starred' && !p.starred) return false;
    if (['new', 'learning', 'mastered'].includes(state.browseFilter) && st !== state.browseFilter) {
      return false;
    }
    if (query) {
      const hay = `${card.front}\n${card.back}\n${card.hint}\n${(card.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  els.browseSummary.textContent = `${deck.title} · 顯示 ${filtered.length} / ${deck.cards.length} 張`;

  if (!filtered.length) {
    els.browseList.innerHTML = `<p class="helper-note">找不到符合條件的卡片。</p>`;
    return;
  }

  const statusText = { new: '新卡片', learning: '學習中', mastered: '已熟記' };
  els.browseList.innerHTML = filtered
    .slice(0, 300)
    .map((card, idx) => {
      const p = getProgress(card.id);
      const st = statusText[getCardStatus(p)];
      const starMark = p.starred ? '★' : '☆';
      return `
        <div class="browse-card-row" data-jump-card="${escapeHtml(card.id)}">
          <div class="browse-row-head">
            <span class="browse-row-status">#${idx + 1} · ${st}</span>
            <button class="deck-delete-btn" data-browse-star="${escapeHtml(card.id)}" type="button" title="切換星號">${starMark}</button>
          </div>
          <div class="browse-row-front">${escapeHtml(card.front)}</div>
          <div class="browse-row-back">${escapeHtml(card.back)}</div>
        </div>
      `;
    })
    .join('');
}

function jumpToCardInSession(cardId) {
  const deck = getActiveDeck();
  if (!deck) return;
  const scoped = state.chapterFilter === 'all'
    ? deck.cards
    : deck.cards.filter((c) => c.section === state.chapterFilter);
  const idx = scoped.findIndex((c) => c.id === cardId);
  if (idx === -1) return;

  const rotated = [...scoped.slice(idx), ...scoped.slice(0, idx)];
  closeOverlays();
  startSession({ customCards: rotated, forceShuffle: false });
}

// ============================================================================
// Creator, Local Import & Direct GitHub Upload
// ============================================================================

function updateCreatorPreview() {
  const text = els.creatorContent.value;
  const filename = els.creatorFilename.value.trim() || 'custom-deck.md';
  try {
    const parsed = parseDeckContent(text, filename);
    els.creatorCount.textContent = `已解析 ${parsed.cards.length} 張`;
    return parsed;
  } catch {
    els.creatorCount.textContent = '格式無法解析';
    return { title: '', description: '', cards: [] };
  }
}

function buildCreatorDeckObject() {
  const rawTitle = els.creatorTitle.value.trim();
  let filename = els.creatorFilename.value.trim();
  const rawContent = els.creatorContent.value.trim();
  if (!rawContent) {
    showToast('請先輸入卡片內容');
    return null;
  }

  if (!filename) {
    const slug = (rawTitle || 'my-deck')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'my-deck';
    filename = `${slug}.md`;
  }
  if (!/\.(md|csv|tsv|txt|json)$/i.test(filename)) {
    filename += '.md';
  }

  const parsed = parseDeckContent(rawContent, filename);
  if (!parsed.cards.length) {
    showToast('未解析到任何卡片，請參考「GitHub 上傳格式」範例', 3000);
    return null;
  }

  const title = rawTitle || parsed.title || titleFromFilename(filename);
  const deck = hydrateDeck({
    id: `local:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    path: filename,
    title,
    description: parsed.description || '',
    format: filename.split('.').pop(),
    source: 'local',
    updatedAt: new Date().toISOString(),
    cards: parsed.cards
  });

  return { deck, filename, rawContent };
}

function saveLocalDeckAndStudy(deck) {
  state.localDecks.unshift(deck);
  saveLocalDecks(state.localDecks);
  state.activeDeckId = deck.id;
  state.studyFilter = 'all';
  state.chapterFilter = 'all';
  renderDeckListInSettings();
  closeOverlays();
  startSession();
  showToast(`已加入「${deck.title}」（${deck.cards.length} 張卡片）`);
}

async function importLocalFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  let importedCount = 0;
  let lastDeck = null;

  for (const file of files) {
    if (!isSupportedDeckFile(file.name)) {
      showToast(`不支援的檔案格式：${file.name}`, 2800);
      continue;
    }
    try {
      let parsed;
      if (/\.docx$/i.test(file.name)) {
        const buf = await file.arrayBuffer();
        parsed = await parseDocxArrayBuffer(buf, file.name);
      } else {
        const text = await file.text();
        parsed = parseDeckContent(text, file.name);
      }
      if (!parsed.cards.length) {
        showToast(`檔案 ${file.name} 未解析到卡片`, 2600);
        continue;
      }
      const deck = hydrateDeck({
        id: `local:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        path: file.name,
        title: parsed.title,
        description: parsed.description,
        format: file.name.split('.').pop(),
        source: 'local',
        updatedAt: new Date().toISOString(),
        sections: parsed.sections || [],
        cards: parsed.cards
      });
      state.localDecks.unshift(deck);
      lastDeck = deck;
      importedCount += 1;
    } catch (err) {
      showToast(`匯入 ${file.name} 失敗：${err.message}`, 3000);
    }
  }

  if (importedCount > 0 && lastDeck) {
    saveLocalDecks(state.localDecks);
    state.activeDeckId = lastDeck.id;
    state.studyFilter = 'all';
    state.chapterFilter = 'all';
    updateSettings({ lastDeckId: lastDeck.id, lastChapterFilter: 'all', lastStudyFilter: 'all', lastCardId: '' });
    renderDeckListInSettings();
    closeOverlays();
    if (state.viewMode === 'reader') {
      renderReaderView();
    } else {
      startSession();
    }
    showToast(`已匯入 ${importedCount} 份卡組`);
  }
}

// ============================================================================
// Stats View
// ============================================================================

function renderStatsInSettings() {
  const activity = loadActivity();
  const streak = computeStreak(activity);
  const todayCount = activity[todayKey()] || 0;
  const now = Date.now();

  let mastered = 0;
  let due = 0;
  const seenCardIds = new Set();
  for (const deck of getAllDecks()) {
    for (const card of deck.cards) {
      if (seenCardIds.has(card.id)) continue;
      seenCardIds.add(card.id);
      const p = getProgress(card.id);
      if (getCardStatus(p) === 'mastered') mastered += 1;
      if (isCardDue(p, now)) due += 1;
    }
  }

  els.statsStreak.textContent = String(streak);
  els.statsToday.textContent = String(todayCount);
  els.statsMastered.textContent = String(mastered);
  els.statsDue.textContent = String(due);

  const days = getRecentActivityDays(14);
  const maxCount = Math.max(1, ...days.map((d) => d.count));
  els.activityBars.innerHTML = days
    .map((d) => {
      const heightPct = d.count === 0 ? 10 : Math.max(22, Math.round((d.count / maxCount) * 100));
      return `<div class="activity-bar ${d.count > 0 ? 'has-activity' : ''}" style="height:${heightPct}%" title="${d.date}：複習 ${d.count} 次"></div>`;
    })
    .join('');
}

// ============================================================================
// Touch Swipe Gestures (Mobile)
// ============================================================================

function setupTouchGestures() {
  let startX = 0;
  let startY = 0;
  let deltaX = 0;
  let tracking = false;
  let swiped = false;

  els.cardScene.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || state.isAnimatingAdvance) return;
    if (e.target.closest('button') || e.target.closest('.occlude-mask')) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    deltaX = 0;
    tracking = true;
    swiped = false;
  }, { passive: true });

  els.cardScene.addEventListener('touchmove', (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!swiped && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) {
      tracking = false;
      return;
    }
    if (Math.abs(dx) > 14) {
      swiped = true;
      deltaX = dx;
      els.flashcard.classList.add('is-swiping');
      const flipDeg = state.isFlipped ? 180 : 0;
      const rot = Math.max(-8, Math.min(8, dx * 0.04));
      els.flashcard.style.transform = `translateX(${dx * 0.65}px) rotate(${rot}deg) rotateY(${flipDeg}deg)`;
    }
  }, { passive: true });

  els.cardScene.addEventListener('touchend', () => {
    if (!tracking) return;
    tracking = false;
    els.flashcard.classList.remove('is-swiping');

    if (swiped) {
      if (deltaX <= -85) {
        els.flashcard.style.transform = '';
        rateCurrentCard(1);
      } else if (deltaX >= 85) {
        els.flashcard.style.transform = '';
        rateCurrentCard(3);
      } else {
        els.flashcard.style.transform = '';
      }
      els.flashcard.dataset.justSwiped = '1';
      setTimeout(() => {
        delete els.flashcard.dataset.justSwiped;
      }, 60);
    }
  });
}

const translationCache = new Map();

function cleanForTranslate(text) {
  return String(text || '')
    .replace(/^\s*[-*•^]+\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function parseDictChromeJson(data) {
  if (!Array.isArray(data)) return '';
  return data
    .map((item) => (Array.isArray(item) ? String(item[0] ?? '') : typeof item === 'string' ? item : ''))
    .join('')
    .trim();
}

async function translateChunk(chunk, sourceLang, targetLang) {
  const endpoints = [
    async () => {
      const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(chunk)}`;
      const res = await fetch(url);
      if (!res.ok) return '';
      return parseDictChromeJson(await res.json());
    },
    async () => {
      const url = `https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(chunk)}`;
      const res = await fetch(url);
      if (!res.ok) return '';
      return parseDictChromeJson(await res.json());
    },
    async () => {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(chunk)}`;
      const res = await fetch(url);
      if (!res.ok) return '';
      const data = await res.json();
      return Array.isArray(data?.[0])
        ? data[0].map((seg) => seg?.[0] || '').join('').trim()
        : '';
    },
    async () => {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk.slice(0, 500))}&langpair=${encodeURIComponent(sourceLang)}|${encodeURIComponent(targetLang)}`;
      const res = await fetch(url);
      if (!res.ok) return '';
      const data = await res.json();
      const translated = String(data?.responseData?.translatedText || '').trim();
      if (!translated || /MYMEMORY WARNING/i.test(translated)) return '';
      return translated;
    }
  ];

  for (const run of endpoints) {
    try {
      const out = await run();
      if (out) return out;
    } catch {
      // Try next endpoint
    }
  }
  return '';
}

async function translateText(text) {
  const clean = cleanForTranslate(text);
  if (!clean) return '';

  const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (clean.match(/[a-zA-Z]/g) || []).length;
  const isMostlyChinese = cjkCount > 0 && cjkCount * 2 >= latinCount;
  let sourceLang = isMostlyChinese ? 'zh-TW' : 'en';
  let targetLang = isMostlyChinese ? 'en' : 'zh-TW';
  const cacheKey = `${targetLang}:${clean}`;

  if (translationCache.has(cacheKey)) {
    return translationCache.get(cacheKey);
  }

  // Split long text cleanly so query URLs remain short
  const chunks = [];
  if (clean.length <= 700) {
    chunks.push(clean);
  } else {
    let cur = '';
    for (const line of clean.split(/\n+/)) {
      if ((cur + '\n' + line).length > 700 && cur) {
        chunks.push(cur.trim());
        cur = line;
      } else {
        cur = cur ? `${cur}\n${line}` : line;
      }
    }
    if (cur.trim()) chunks.push(cur.trim());
  }

  const translateAllChunks = async (sl, tl) => {
    const parts = [];
    for (const ch of chunks) {
      const out = await translateChunk(ch, sl, tl);
      if (!out) throw new Error('Translation failed');
      parts.push(out);
    }
    return parts.join('\n').trim();
  };

  let result = await translateAllChunks(sourceLang, targetLang);
  if (result.toLowerCase() === clean.toLowerCase()) {
    const altSource = targetLang === 'en' ? 'en' : 'zh-TW';
    const altTarget = targetLang === 'en' ? 'zh-TW' : 'en';
    const retry = await translateAllChunks(altSource, altTarget).catch(() => '');
    if (retry) result = retry;
  }

  if (!result) throw new Error('Empty translation');
  translationCache.set(cacheKey, result);
  return result;
}

async function toggleCardTranslation(side) {
  const item = getCurrentItem();
  if (!item) return;
  const { card } = item;

  const isFront = side === 'front';
  const box = isFront ? els.cardFrontTranslation : els.cardBackTranslation;
  const btn = isFront ? els.btnTranslateFront : els.btnTranslateBack;

  if (!box.classList.contains('hidden')) {
    box.classList.add('hidden');
    btn.setAttribute('aria-pressed', 'false');
    return;
  }

  const reversed = state.settings.reverseSides;
  const rawText = isFront
    ? (reversed ? card.back : card.front)
    : (reversed ? card.front : card.back);

  box.classList.remove('hidden');
  btn.setAttribute('aria-pressed', 'true');
  box.textContent = '翻譯中…';

  try {
    const result = await translateText(rawText);
    box.textContent = result || '（無法翻譯）';
  } catch {
    box.textContent = '翻譯失敗，請檢查網路連線';
  }
}

function getActiveBioDiagram() {
  return BIO_DIAGRAMS.find((d) => d.id === state.bio.diagramId) || BIO_DIAGRAMS[0];
}

function rerollBioXY() {
  const diag = getActiveBioDiagram();
  const pool = [...diag.parts].sort(() => Math.random() - 0.5);
  const count = Math.min(3, pool.length);
  const labels = ['X', 'Y', 'Z'];
  state.bio.xyPins = pool.slice(0, count).map((part, i) => ({
    label: labels[i],
    partId: part.id
  }));
  state.bio.revealedIds.clear();
}

function openBioMode() {
  state.viewMode = 'bio';
  els.studyStage.classList.add('hidden');
  els.completeStage.classList.add('hidden');
  els.emptyStage.classList.add('hidden');
  els.readerStage.classList.add('hidden');
  els.mcStage.classList.add('hidden');
  if (els.btnModeStudy) {
    els.btnModeStudy.classList.remove('active');
    els.btnModeStudy.setAttribute('aria-pressed', 'false');
  }
  els.btnMc.setAttribute('aria-pressed', 'false');
  els.btnMc.classList.remove('active');
  els.btnReader.setAttribute('aria-pressed', 'false');
  els.btnReader.classList.remove('active');
  els.bioStage.classList.remove('hidden');
  els.btnBio.setAttribute('aria-pressed', 'true');
  els.btnBio.classList.add('active');
  if (state.bio.xyPins.length === 0) rerollBioXY();
  renderBioStage();
}

function closeBioMode() {
  state.viewMode = 'study';
  els.bioStage.classList.add('hidden');
  els.btnBio.setAttribute('aria-pressed', 'false');
  els.btnBio.classList.remove('active');
  if (els.btnModeStudy) {
    els.btnModeStudy.classList.add('active');
    els.btnModeStudy.setAttribute('aria-pressed', 'true');
  }
  els.studyStage.classList.remove('hidden');
  renderCurrentCard();
}

function getAllMcQuestions() {
  return [...MC_QUESTIONS, ...(state.customMcQuestions || [])];
}

function ensureMcOrder() {
  const all = getAllMcQuestions();
  if (state.mc.order.length !== all.length) {
    const indices = all.map((_, i) => i);
    state.mc.order = state.mc.shuffled ? indices.sort(() => Math.random() - 0.5) : indices;
    if (state.mc.idx >= all.length) state.mc.idx = 0;
  }
  return all;
}

function getActiveMcQuestion() {
  const all = ensureMcOrder();
  const qIndex = state.mc.order[state.mc.idx] ?? 0;
  return all[qIndex] || all[0];
}

function openMcMode() {
  stopSpeaking();
  state.viewMode = 'mc';
  ensureMcOrder();
  els.studyStage.classList.add('hidden');
  els.completeStage.classList.add('hidden');
  els.emptyStage.classList.add('hidden');
  els.readerStage.classList.add('hidden');
  els.bioStage.classList.add('hidden');
  if (els.btnModeStudy) {
    els.btnModeStudy.classList.remove('active');
    els.btnModeStudy.setAttribute('aria-pressed', 'false');
  }
  els.btnBio.setAttribute('aria-pressed', 'false');
  els.btnBio.classList.remove('active');
  els.btnReader.setAttribute('aria-pressed', 'false');
  els.btnReader.classList.remove('active');
  els.mcStage.classList.remove('hidden');
  els.btnMc.setAttribute('aria-pressed', 'true');
  els.btnMc.classList.add('active');
  renderMcStage();
}

function closeMcMode() {
  state.viewMode = 'study';
  els.mcStage.classList.add('hidden');
  els.btnMc.setAttribute('aria-pressed', 'false');
  els.btnMc.classList.remove('active');
  if (els.btnModeStudy) {
    els.btnModeStudy.classList.add('active');
    els.btnModeStudy.setAttribute('aria-pressed', 'true');
  }
  els.studyStage.classList.remove('hidden');
  renderCurrentCard();
}

function selectMcOption(letter) {
  const q = getActiveMcQuestion();
  if (!q || state.mc.answers[q.id]) return;
  state.mc.answers[q.id] = letter;
  renderMcStage();
}

let mcPhotoSeq = 0;
async function renderMcDiagramAdaptive(q) {
  const seq = ++mcPhotoSeq;
  if (!q || !q.diagram) {
    els.mcDiagramWrap.classList.add('hidden');
    els.mcDiagramImg.removeAttribute('src');
    return;
  }
  els.mcDiagramWrap.classList.remove('hidden');
  const rawSrc = q.diagram.startsWith('idb:') ? await getCardPhoto(q.diagram) : q.diagram;
  if (seq !== mcPhotoSeq || !rawSrc) return;

  const autoCrop = Boolean(state.settings.photoAutoCrop);
  const adaptDark = Boolean(state.settings.photoAdaptDark);
  els.mcDiagramWrap.classList.toggle('is-raw-photo', !autoCrop && !adaptDark);

  const theme = resolveTheme(state.settings.theme);
  const { url } = await processAdaptivePhoto(rawSrc, { theme, autoCrop, adaptDark });
  if (seq !== mcPhotoSeq) return;
  els.mcDiagramImg.src = url;
  els.mcDiagramImg.alt = `Question ${q.id} Diagram`;
}

function renderMcStage() {
  const all = ensureMcOrder();
  const q = getActiveMcQuestion();
  if (!q) return;

  const total = state.mc.order.length;
  const chosen = state.mc.answers[q.id] || '';
  const correctCount = all.filter((item) => state.mc.answers[item.id] === item.answer).length;
  const answeredCount = Object.keys(state.mc.answers).length;

  els.mcTopicBadge.textContent = q.topic || 'HKDSE Bio MC';
  els.mcScorePill.textContent = `答對 ${correctCount} / ${total}` + (answeredCount > 0 ? `（已作答 ${answeredCount} 題）` : '');
  els.btnMcShuffle.classList.toggle('active', state.mc.shuffled);
  if (els.btnMcPhotoAdapt) {
    els.btnMcPhotoAdapt.classList.toggle(
      'active',
      Boolean(state.settings.photoAutoCrop || state.settings.photoAdaptDark)
    );
  }

  els.mcJumpStrip.innerHTML = state.mc.order
    .map((qIdx, pos) => {
      const item = all[qIdx];
      const ans = state.mc.answers[item.id];
      const cls = [
        'mc-jump-pill',
        pos === state.mc.idx ? 'is-current' : '',
        ans ? (ans === item.answer ? 'is-right' : 'is-wrong') : ''
      ].filter(Boolean).join(' ');
      return `<button class="${cls}" data-mc-pos="${pos}" type="button">${pos + 1}</button>`;
    })
    .join('');

  els.mcQId.textContent = `[${q.id}]`;
  els.mcQTag.textContent = q.tag || 'MC';

  if (q.directions) {
    els.mcDirections.textContent = q.directions;
    els.mcDirections.classList.remove('hidden');
  } else {
    els.mcDirections.classList.add('hidden');
  }

  renderMcDiagramAdaptive(q);

  els.mcQuestionText.textContent = q.question;

  if (Array.isArray(q.columns) && q.columns.length === 2) {
    els.mcColHeader.innerHTML = `<span></span><span>${escapeHtml(q.columns[0])}</span><span>${escapeHtml(q.columns[1])}</span>`;
    els.mcColHeader.classList.remove('hidden');
  } else {
    els.mcColHeader.classList.add('hidden');
  }

  const letters = ['A', 'B', 'C', 'D'];
  els.mcOptionsList.innerHTML = letters
    .map((letter) => {
      const opt = q.options[letter];
      if (!opt) return '';
      const isCorrectOpt = letter === q.answer;
      const isChosenOpt = letter === chosen;
      let statusCls = '';
      let statusBadge = '';
      if (chosen) {
        if (isCorrectOpt) {
          statusCls = 'is-correct';
          statusBadge = '<span class="mc-opt-status">✓ 正確</span>';
        } else if (isChosenOpt) {
          statusCls = 'is-wrong';
          statusBadge = '<span class="mc-opt-status">✗ 你的選擇</span>';
        }
      }
      const bodyHtml = Array.isArray(opt.cols) && opt.cols.length === 2
        ? `<span class="mc-option-cols"><span class="mc-opt-body">${escapeHtml(opt.cols[0])}</span><span class="mc-opt-body">${escapeHtml(opt.cols[1])}</span></span>`
        : `<span class="mc-opt-body">${escapeHtml(opt.text)}</span>`;

      const whyHtml = chosen && opt.why
        ? `<div class="mc-option-why">${escapeHtml(opt.why)}</div>`
        : '';

      return `
        <button class="mc-option ${statusCls}" data-mc-letter="${letter}" type="button" ${chosen ? 'disabled' : ''}>
          <span class="mc-option-main">
            <span class="mc-opt-letter">${letter}</span>
            ${bodyHtml}
            ${statusBadge}
          </span>
          ${whyHtml}
        </button>
      `;
    })
    .join('');

  els.mcProgressLabel.textContent = `${state.mc.idx + 1} / ${total}`;
  els.btnMcPrev.disabled = state.mc.idx <= 0;
  els.btnMcNext.disabled = state.mc.idx >= total - 1;
}

let bioPhotoSeq = 0;
async function renderBioStage() {
  const diag = getActiveBioDiagram();
  const isXY = state.bio.mode === 'xy';
  const seq = ++bioPhotoSeq;

  els.bioDiagramTabs.innerHTML = BIO_DIAGRAMS.map(
    (d) => `<button class="chip-btn ${d.id === diag.id ? 'active' : ''}" data-bio-id="${d.id}" type="button">${escapeHtml(d.title)}</button>`
  ).join('');

  els.btnBioMode.textContent = isXY ? '隨機 X / Y' : '遮擋全部';
  els.btnBioMode.classList.toggle('active', isXY);
  els.btnBioReroll.classList.toggle('hidden', !isXY);

  const autoCrop = Boolean(state.settings.photoAutoCrop);
  const adaptDark = Boolean(state.settings.photoAdaptDark);
  if (els.btnBioPhotoAdapt) {
    els.btnBioPhotoAdapt.classList.toggle('active', autoCrop || adaptDark);
  }
  if (els.bioCanvasWrap) {
    els.bioCanvasWrap.classList.toggle('is-raw-photo', !autoCrop && !adaptDark);
  }

  const targetParts = isXY
    ? state.bio.xyPins.map((p) => ({ ...diag.parts.find((pt) => pt.id === p.partId), label: p.label })).filter((p) => p.id)
    : diag.parts.map((p, i) => ({ ...p, label: String(i + 1) }));

  const allRevealed = targetParts.length > 0 && targetParts.every((p) => state.bio.revealedIds.has(p.id));
  els.btnBioReveal.textContent = allRevealed ? '全部遮擋' : '全部揭曉';

  els.bioQaPanel.innerHTML = targetParts
    .map((p) => {
      const revealed = state.bio.revealedIds.has(p.id);
      return `
        <div class="bio-qa-card" data-part-id="${p.id}">
          <div class="bio-qa-head">
            <span class="bio-qa-badge">${escapeHtml(p.label)}</span>
            <span class="bio-qa-name">${revealed ? escapeHtml(p.name) : '點擊揭曉部位與功能'}</span>
          </div>
          ${revealed ? `<div class="bio-qa-fn">${escapeHtml(p.fn)}</div>` : '<div class="bio-qa-hidden">點擊揭曉</div>'}
        </div>
      `;
    })
    .join('');

  const theme = resolveTheme(state.settings.theme);
  const { url, cropBox } = await processAdaptivePhoto(diag.image, { theme, autoCrop, adaptDark });
  if (seq !== bioPhotoSeq) return;

  els.bioDiagramImg.src = url;
  els.bioDiagramImg.alt = diag.title;

  els.bioPinsLayer.innerHTML = targetParts
    .map((p) => {
      const revealed = state.bio.revealedIds.has(p.id);
      const mapped = remapPercentCoords(p.x, p.y, cropBox);
      const pinText = isXY ? (revealed ? `${p.label}: ${p.name.split(' ')[0]}` : p.label) : (revealed ? p.name.split(' ')[0] : '???');
      return `<button class="bio-pin ${revealed ? 'is-revealed' : 'is-occluded'}" data-part-id="${p.id}" style="left:${mapped.x}%;top:${mapped.y}%;" type="button">${escapeHtml(pinText)}</button>`;
    })
    .join('');
}

let sleepKeepaliveAudio = null;
let sleepSpeechAudio = null;
let sleepKeepaliveUrl = null;

function getSilentKeepaliveUrl() {
  if (sleepKeepaliveUrl) return sleepKeepaliveUrl;
  const sampleRate = 8000;
  const durationSec = 3;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  sleepKeepaliveUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  return sleepKeepaliveUrl;
}

function getSleepRate() {
  return Math.min(2.0, Math.max(0.5, Number(state.settings.speechRate) || 0.85));
}

function getTtsAudioUrls(chunk) {
  const pref = state.settings.speechLang || 'auto';
  const cjk = (chunk.match(/[\u4e00-\u9fff]/g) || []).length;
  const detected = pref === 'auto'
    ? detectLanguage(chunk)
    : (cjk === 0 && /[a-zA-Z]/.test(chunk) ? 'en-US' : pref);

  let gLang = 'en';
  let bdLang = 'en';
  if (pref === 'zh-HK' && cjk > 0) {
    gLang = 'yue';
    bdLang = 'zh';
  } else if (detected === 'ja-JP') {
    gLang = 'ja';
    bdLang = 'jp';
  } else if (detected.startsWith('zh')) {
    gLang = 'zh-TW';
    bdLang = 'zh';
  }

  const urls = [
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(gLang)}&q=${encodeURIComponent(chunk)}`
  ];
  if (gLang === 'en') {
    urls.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(chunk)}&type=2`);
  }
  urls.push(
    `https://fanyi.baidu.com/gettts?lan=${encodeURIComponent(bdLang)}&text=${encodeURIComponent(chunk)}&spd=5&source=web`
  );
  return urls;
}

function clearSleepTimers() {
  if (state.sleepAudioTimer) {
    clearTimeout(state.sleepAudioTimer);
    state.sleepAudioTimer = null;
  }
  state.sleepNextTriggerAt = 0;
}

function sleepStepCard(dir) {
  if (dir > 0) {
    if (state.queue.length > 1) {
      const current = state.queue.shift();
      if (current) {
        state.prevStack.push(current);
        if (state.prevStack.length > 100) state.prevStack.shift();
      }
      renderCurrentCard({ animateEnter: false, autoSpeak: false });
    } else if (state.prevStack.length > 0) {
      const all = [...state.prevStack, ...state.queue];
      state.prevStack = [];
      state.queue = all;
      renderCurrentCard({ animateEnter: false, autoSpeak: false });
    }
  } else if (dir < 0) {
    if (state.prevStack.length > 0) {
      const prev = state.prevStack.pop();
      if (prev) state.queue.unshift(prev);
      renderCurrentCard({ animateEnter: false, autoSpeak: false });
    } else if (state.queue.length > 1) {
      const last = state.queue.pop();
      if (last) state.queue.unshift(last);
      renderCurrentCard({ animateEnter: false, autoSpeak: false });
    }
  }
}

function updateSleepMediaSession(card) {
  if (!('mediaSession' in navigator)) return;
  try {
    const qPreview = (state.settings.reverseSides ? card.back : card.front) || '';
    const title = qPreview.replace(/^\^+/gm, '').trim().slice(0, 60) || card.section || '睡眠純念答案';
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: 'Mono Cards · 睡眠純念答案',
      album: getActiveDeck()?.title || card.section || 'Flashcards'
    });
    navigator.mediaSession.playbackState = state.sleepAudioPaused ? 'paused' : 'playing';
    navigator.mediaSession.setActionHandler('play', resumeSleepAudio);
    navigator.mediaSession.setActionHandler('pause', pauseSleepAudio);
    navigator.mediaSession.setActionHandler('stop', stopSleepAudio);
    navigator.mediaSession.setActionHandler('nexttrack', () => {
      if (!state.sleepAudioActive) return;
      clearSleepTimers();
      sleepStepCard(1);
      playSleepAudioCard();
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => {
      if (!state.sleepAudioActive) return;
      clearSleepTimers();
      sleepStepCard(-1);
      playSleepAudioCard();
    });
  } catch {
    // Ignore unsupported MediaSession actions
  }
}

function scheduleSleepAdvance(delayMs, advanceFn) {
  clearSleepTimers();
  state.sleepNextTriggerAt = Date.now() + delayMs;
  const runIfDue = () => {
    if (!state.sleepAudioActive || state.sleepAudioPaused || !state.sleepNextTriggerAt) return;
    if (Date.now() + 30 >= state.sleepNextTriggerAt) {
      clearSleepTimers();
      advanceFn();
    }
  };
  state.sleepAudioTimer = setTimeout(runIfDue, delayMs);
}

function handleSleepTickCheck() {
  if (!state.sleepAudioActive || state.sleepAudioPaused || !state.sleepNextTriggerAt) return;
  if (Date.now() >= state.sleepNextTriggerAt) {
    clearSleepTimers();
    advanceAfterSleepChunk();
  }
}

function advanceAfterSleepChunk() {
  if (!state.sleepAudioActive || state.sleepAudioPaused) return;
  state.sleepChunkIndex += 1;
  state.sleepChunkUrlIndex = 0;
  if (state.sleepChunkIndex < state.sleepChunks.length) {
    playCurrentSleepChunk();
  } else {
    sleepStepCard(1);
    playSleepAudioCard();
  }
}

function ensureSleepAudioElements() {
  if (!sleepKeepaliveAudio) {
    sleepKeepaliveAudio = new Audio(getSilentKeepaliveUrl());
    sleepKeepaliveAudio.loop = true;
    sleepKeepaliveAudio.playsInline = true;
    sleepKeepaliveAudio.volume = 0.02;
    sleepKeepaliveAudio.addEventListener('timeupdate', handleSleepTickCheck);
  }
  if (!sleepSpeechAudio) {
    sleepSpeechAudio = new Audio();
    sleepSpeechAudio.playsInline = true;
    sleepSpeechAudio.preload = 'auto';
    sleepSpeechAudio.addEventListener('playing', () => {
      try {
        sleepSpeechAudio.playbackRate = getSleepRate();
      } catch {
        // Ignore unsupported rate
      }
    });
    sleepSpeechAudio.addEventListener('ended', () => {
      if (!state.sleepAudioActive || state.sleepAudioPaused) return;
      const isLastChunk = state.sleepChunkIndex + 1 >= state.sleepChunks.length;
      const delay = isLastChunk
        ? 1100
        : Math.min(1200, Math.max(180, Number(state.settings.speechPauseMs) || 350));
      scheduleSleepAdvance(delay, advanceAfterSleepChunk);
    });
    sleepSpeechAudio.addEventListener('error', () => {
      if (!state.sleepAudioActive || state.sleepAudioPaused) return;
      const chunk = state.sleepChunks[state.sleepChunkIndex];
      if (!chunk) {
        scheduleSleepAdvance(400, advanceAfterSleepChunk);
        return;
      }
      state.sleepChunkUrlIndex += 1;
      if (state.sleepChunkUrlIndex < chunk.urls.length) {
        playCurrentSleepChunk();
      } else if (document.visibilityState === 'visible' && isTtsSupported()) {
        speakText(chunk.text, {
          lang: state.settings.speechLang,
          rate: state.settings.speechRate,
          pitch: state.settings.speechPitch,
          pauseMs: 0,
          volume: state.settings.speechVolume,
          onStateChange: (speaking) => {
            if (!speaking && state.sleepAudioActive && !state.sleepAudioPaused) {
              scheduleSleepAdvance(900, advanceAfterSleepChunk);
            }
          }
        });
      } else {
        scheduleSleepAdvance(500, advanceAfterSleepChunk);
      }
    });
  }
}

function playCurrentSleepChunk() {
  if (!state.sleepAudioActive || state.sleepAudioPaused) return;
  const chunk = state.sleepChunks[state.sleepChunkIndex];
  if (!chunk) {
    scheduleSleepAdvance(1100, () => {
      sleepStepCard(1);
      playSleepAudioCard();
    });
    return;
  }
  const url = chunk.urls[state.sleepChunkUrlIndex] || chunk.urls[0];
  ensureSleepAudioElements();
  sleepSpeechAudio.src = url;
  try {
    sleepSpeechAudio.playbackRate = getSleepRate();
  } catch {
    // Ignore
  }
  sleepSpeechAudio.volume = Math.min(1.0, Math.max(0.05, Number(state.settings.speechVolume ?? 1.0)));
  const p = sleepSpeechAudio.play();
  if (p && typeof p.catch === 'function') {
    p.catch(() => {
      if (state.sleepAudioActive && !state.sleepAudioPaused) {
        sleepSpeechAudio.dispatchEvent(new Event('error'));
      }
    });
  }
}

function pauseSleepAudio() {
  if (!state.sleepAudioActive) return;
  state.sleepAudioPaused = true;
  clearSleepTimers();
  if (sleepSpeechAudio) sleepSpeechAudio.pause();
  if (sleepKeepaliveAudio) sleepKeepaliveAudio.pause();
  stopSpeaking();
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'paused';
    } catch {
      // Ignore
    }
  }
}

function resumeSleepAudio() {
  if (!state.sleepAudioActive) return;
  state.sleepAudioPaused = false;
  ensureSleepAudioElements();
  sleepKeepaliveAudio.play().catch(() => {});
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'playing';
    } catch {
      // Ignore
    }
  }
  playCurrentSleepChunk();
}

function stopSleepAudio() {
  state.sleepAudioActive = false;
  state.sleepAudioPaused = false;
  clearSleepTimers();
  if (sleepSpeechAudio) {
    sleepSpeechAudio.pause();
    sleepSpeechAudio.removeAttribute('src');
    sleepSpeechAudio.load();
  }
  if (sleepKeepaliveAudio) {
    sleepKeepaliveAudio.pause();
  }
  stopSpeaking();
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'none';
    } catch {
      // Ignore
    }
  }
  els.btnSleepAudio.classList.remove('active');
  els.btnSleepAudio.setAttribute('aria-pressed', 'false');
}

function playSleepAudioCard() {
  if (!state.sleepAudioActive) return;
  const item = getCurrentItem();
  if (!item) return;
  const { card } = item;
  const reversed = state.settings.reverseSides;
  const answerText = (reversed ? card.front : card.back) || '';
  const chunks = splitAudioChunks(answerText, 160);

  state.sleepChunks = (chunks.length ? chunks : ['（空白答案）']).map((txt) => ({
    text: txt,
    urls: getTtsAudioUrls(txt)
  }));
  state.sleepChunkIndex = 0;
  state.sleepChunkUrlIndex = 0;

  updateSleepMediaSession(card);
  playCurrentSleepChunk();
}

function startSleepAudio() {
  const item = getCurrentItem();
  if (!item) {
    showToast('目前沒有可朗讀的卡片');
    return;
  }
  stopSpeaking();
  state.sleepAudioActive = true;
  state.sleepAudioPaused = false;
  els.btnSleepAudio.classList.add('active');
  els.btnSleepAudio.setAttribute('aria-pressed', 'true');
  ensureSleepAudioElements();
  // Synchronously unlock both audio channels inside the user tap gesture for iOS lock-screen playback
  sleepKeepaliveAudio.play().catch(() => {});
  showToast('已開啟睡眠純念答案（鎖屏 / 背景可連播）');
  playSleepAudioCard();
}

// ============================================================================
// Event Wiring
// ============================================================================

function bindEvents() {
  if (els.btnModeStudy) {
    els.btnModeStudy.addEventListener('click', () => {
      if (state.viewMode === 'bio') closeBioMode();
      else if (state.viewMode === 'mc') closeMcMode();
      else if (state.viewMode === 'reader') exitReaderMode();
    });
  }

  if (els.btnTools) {
    els.btnTools.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = els.popoverTools.classList.contains('hidden');
      closeAllPopovers();
      if (willOpen) {
        els.popoverTools.classList.remove('hidden');
        els.btnTools.setAttribute('aria-expanded', 'true');
      }
    });
  }

  if (els.btnWallpaper) {
    els.btnWallpaper.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = els.popoverWallpaper.classList.contains('hidden');
      closeAllPopovers();
      if (willOpen) {
        els.popoverWallpaper.classList.remove('hidden');
        els.btnWallpaper.setAttribute('aria-expanded', 'true');
      }
    });
  }

  if (els.popoverWallpaper) {
    els.popoverWallpaper.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wallpaper]');
      if (!btn) return;
      updateSettings({ wallpaper: btn.dataset.wallpaper });
      closeWallpaperPopover();
    });
  }

  const toggleSmartPhotoMode = () => {
    const currentlyOn = Boolean(state.settings.photoAutoCrop || state.settings.photoAdaptDark);
    const next = !currentlyOn;
    updateSettings({ photoAutoCrop: next, photoAdaptDark: next });
    showToast(next ? '已開啟圖片自動去背裁切與深色自適應' : '已切換回原始圖片顯示', 1800);
  };

  if (els.btnBioPhotoAdapt) {
    els.btnBioPhotoAdapt.addEventListener('click', toggleSmartPhotoMode);
  }
  if (els.btnMcPhotoAdapt) {
    els.btnMcPhotoAdapt.addEventListener('click', toggleSmartPhotoMode);
  }

  // Custom Photo MC Creator
  const previewPendingMcPhoto = async (rawDataUrl) => {
    state.pendingMcPhotoRaw = rawDataUrl || '';
    if (!rawDataUrl) {
      els.mcUploadPreview.classList.add('hidden');
      els.mcUploadPreview.removeAttribute('src');
      return;
    }
    const { url } = await processAdaptivePhoto(rawDataUrl, {
      theme: resolveTheme(state.settings.theme),
      autoCrop: Boolean(state.settings.photoAutoCrop),
      adaptDark: Boolean(state.settings.photoAdaptDark)
    });
    els.mcUploadPreview.src = url;
    els.mcUploadPreview.classList.remove('hidden');
  };

  if (els.btnMcAdd) {
    els.btnMcAdd.addEventListener('click', () => {
      state.pendingMcPhotoRaw = '';
      els.mcUploadPreview.classList.add('hidden');
      els.mcNewQuestion.value = '';
      els.mcNewA.value = '';
      els.mcNewWhyA.value = '';
      els.mcNewB.value = '';
      els.mcNewWhyB.value = '';
      els.mcNewC.value = '';
      els.mcNewWhyC.value = '';
      els.mcNewD.value = '';
      els.mcNewWhyD.value = '';
      els.mcNewAnswer.value = 'A';
      els.mcNewTopic.value = '';
      openOverlay(els.modalMcAdd);
    });
  }

  if (els.btnMcPickPhoto) {
    els.btnMcPickPhoto.addEventListener('click', () => els.mcPhotoInput.click());
  }

  if (els.mcPhotoInput) {
    els.mcPhotoInput.addEventListener('change', async () => {
      const file = els.mcPhotoInput.files?.[0];
      els.mcPhotoInput.value = '';
      if (!file) return;
      const optUrl = await fileToOptimizedDataUrl(file);
      await previewPendingMcPhoto(optUrl);
    });
  }

  if (els.btnMcSaveNew) {
    els.btnMcSaveNew.addEventListener('click', async () => {
      const question = els.mcNewQuestion.value.trim();
      const a = els.mcNewA.value.trim();
      const b = els.mcNewB.value.trim();
      const c = els.mcNewC.value.trim();
      const d = els.mcNewD.value.trim();
      if (!question || !a || !b || !c || !d) {
        showToast('請填寫題目與 A / B / C / D 四個選項');
        return;
      }
      const id = `MC-${Date.now().toString().slice(-6)}`;
      let diagramRef = '';
      if (state.pendingMcPhotoRaw) {
        diagramRef = `idb:${id}`;
        await saveCardPhoto(diagramRef, state.pendingMcPhotoRaw);
      }
      const ans = els.mcNewAnswer.value || 'A';
      const defaultWhy = (letter) => (letter === ans ? 'Correct.' : 'Incorrect.');
      const newQ = {
        id,
        topic: els.mcNewTopic.value.trim() || '自訂圖片 MC',
        tag: diagramRef ? 'Custom diagram' : 'Custom MC',
        directions: '',
        diagram: diagramRef,
        question,
        options: {
          A: { text: a, why: els.mcNewWhyA.value.trim() || defaultWhy('A') },
          B: { text: b, why: els.mcNewWhyB.value.trim() || defaultWhy('B') },
          C: { text: c, why: els.mcNewWhyC.value.trim() || defaultWhy('C') },
          D: { text: d, why: els.mcNewWhyD.value.trim() || defaultWhy('D') }
        },
        answer: ans
      };
      state.customMcQuestions.push(newQ);
      saveCustomMcQuestions(state.customMcQuestions);
      state.mc.order = [];
      ensureMcOrder();
      state.mc.idx = state.mc.order.length - 1;
      closeOverlays();
      openMcMode();
      showToast('已新增圖片 MC 題目');
    });
  }

  els.btnSleepAudio.addEventListener('click', () => {
    if (state.sleepAudioActive) {
      stopSleepAudio();
      showToast('已停止睡眠純念答案');
    } else {
      startSleepAudio();
    }
    closeToolsPopover();
  });
  els.btnBio.addEventListener('click', () => {
    if (state.viewMode === 'bio') closeBioMode();
    else openBioMode();
  });
  const getDailyMcKey = () => `mono_daily_mc_${todayKey()}`;
  const renderDailyMcCount = () => {
    const val = Number(localStorage.getItem(getDailyMcKey()) || '0') || 0;
    els.dailyMcCount.textContent = String(val);
    return val;
  };
  renderDailyMcCount();
  els.btnDailyMc.addEventListener('click', (e) => {
    if (e.shiftKey) {
      localStorage.setItem(getDailyMcKey(), '0');
      renderDailyMcCount();
      showToast('已歸零今日 MC 計數');
      return;
    }
    const next = renderDailyMcCount() + 1;
    localStorage.setItem(getDailyMcKey(), String(next));
    renderDailyMcCount();
  });
  els.btnDailyMc.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    localStorage.setItem(getDailyMcKey(), '0');
    renderDailyMcCount();
    showToast('已歸零今日 MC 計數');
  });

  els.btnMc.addEventListener('click', () => {
    if (state.viewMode === 'mc') closeMcMode();
    else openMcMode();
  });
  els.btnMcBack.addEventListener('click', closeMcMode);
  els.btnMcReset.addEventListener('click', () => {
    state.mc.answers = {};
    state.mc.idx = 0;
    renderMcStage();
    showToast('已重設 MC 作答紀錄');
  });
  els.btnMcShuffle.addEventListener('click', () => {
    state.mc.shuffled = !state.mc.shuffled;
    const all = getAllMcQuestions();
    const indices = all.map((_, i) => i);
    state.mc.order = state.mc.shuffled ? indices.sort(() => Math.random() - 0.5) : indices;
    state.mc.idx = 0;
    renderMcStage();
  });
  els.btnMcPrev.addEventListener('click', () => {
    if (state.mc.idx > 0) {
      state.mc.idx -= 1;
      renderMcStage();
    }
  });
  els.btnMcNext.addEventListener('click', () => {
    if (state.mc.idx < state.mc.order.length - 1) {
      state.mc.idx += 1;
      renderMcStage();
    }
  });
  els.mcJumpStrip.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mc-pos]');
    if (!btn) return;
    state.mc.idx = Number(btn.dataset.mcPos) || 0;
    renderMcStage();
  });
  els.mcOptionsList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mc-letter]');
    if (!btn) return;
    selectMcOption(btn.dataset.mcLetter);
  });
  els.btnBioBack.addEventListener('click', closeBioMode);
  els.bioDiagramTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bio-id]');
    if (!btn) return;
    state.bio.diagramId = btn.dataset.bioId;
    rerollBioXY();
    renderBioStage();
  });
  els.btnBioMode.addEventListener('click', () => {
    state.bio.mode = state.bio.mode === 'xy' ? 'occlude' : 'xy';
    state.bio.revealedIds.clear();
    if (state.bio.mode === 'xy') rerollBioXY();
    renderBioStage();
  });
  els.btnBioReroll.addEventListener('click', () => {
    rerollBioXY();
    renderBioStage();
  });
  els.btnBioReveal.addEventListener('click', () => {
    const diag = getActiveBioDiagram();
    const targetIds = state.bio.mode === 'xy' ? state.bio.xyPins.map((p) => p.partId) : diag.parts.map((p) => p.id);
    const allRevealed = targetIds.every((id) => state.bio.revealedIds.has(id));
    if (allRevealed) state.bio.revealedIds.clear();
    else targetIds.forEach((id) => state.bio.revealedIds.add(id));
    renderBioStage();
  });
  const toggleBioPart = (e) => {
    const el = e.target.closest('[data-part-id]');
    if (!el) return;
    const id = el.dataset.partId;
    if (state.bio.revealedIds.has(id)) state.bio.revealedIds.delete(id);
    else state.bio.revealedIds.add(id);
    renderBioStage();
  };
  els.bioPinsLayer.addEventListener('click', toggleBioPart);
  els.bioQaPanel.addEventListener('click', toggleBioPart);
  // In-page Chapter Picker
  els.btnChapterPicker.addEventListener('click', () => {
    state.chapterSearch = '';
    els.chapterSearch.value = '';
    renderChapterModal();
    openOverlay(els.modalChapters);
  });

  els.chapterSearch.addEventListener('input', () => {
    state.chapterSearch = els.chapterSearch.value;
    renderChapterModal();
  });

  els.chapterList.addEventListener('click', (e) => {
    const item = e.target.closest('[data-pick-chapter]');
    if (!item) return;
    state.chapterFilter = item.dataset.pickChapter;
    updateSettings({ lastChapterFilter: state.chapterFilter, lastCardId: '' });
    closeOverlays();
    if (state.viewMode === 'reader') {
      syncTopbarFiltersUI(getActiveDeck());
      renderReaderView();
    } else {
      startSession();
    }
  });

  // In-page Study Filter Popover
  els.btnFilterPicker.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTimerPopover();
    const isOpen = !els.popoverFilter.classList.contains('hidden');
    if (isOpen) {
      closeFilterPopover();
    } else {
      els.popoverFilter.classList.remove('hidden');
      els.btnFilterPicker.setAttribute('aria-expanded', 'true');
    }
  });

  els.popoverFilter.addEventListener('click', (e) => {
    const item = e.target.closest('[data-filter]');
    if (!item) return;
    state.studyFilter = item.dataset.filter;
    updateSettings({ lastStudyFilter: state.studyFilter, lastCardId: '' });
    closeFilterPopover();
    if (state.viewMode === 'reader') {
      exitReaderMode();
    } else {
      startSession();
    }
  });

  // In-page 1 / 3 / 5-min Countdown Timer Popover
  els.btnTimer.addEventListener('click', (e) => {
    e.stopPropagation();
    closeFilterPopover();
    const isOpen = !els.popoverTimer.classList.contains('hidden');
    if (isOpen) {
      closeTimerPopover();
    } else {
      els.popoverTimer.classList.remove('hidden');
      els.btnTimer.setAttribute('aria-expanded', 'true');
    }
  });

  els.popoverTimer.addEventListener('click', (e) => {
    const minBtn = e.target.closest('[data-timer-min]');
    if (minBtn) {
      startTimer(Number(minBtn.dataset.timerMin));
      closeTimerPopover();
      return;
    }
    if (e.target.closest('#btn-timer-autonext')) {
      const next = !state.settings.timerAutoNext;
      updateSettings({ timerAutoNext: next });
      renderTimerUI();
      showToast(next ? '已開啟：時間到自動切下一張卡' : '已關閉：時間到不自動切卡', 1800);
      return;
    }
    if (e.target.closest('#btn-timer-pause')) {
      toggleTimerPause();
      closeTimerPopover();
      return;
    }
    if (e.target.closest('#btn-timer-stop')) {
      stopTimer();
      closeTimerPopover();
      showToast('已結束計時', 1400);
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.popover-anchor')) {
      closeAllPopovers();
    }
  });

  // Topbar quick toggles
  els.btnOcclusion.addEventListener('click', () => {
    const next = !state.settings.answerOcclusion;
    updateSettings({ answerOcclusion: next });
    if (state.viewMode === 'reader') {
      state.readerRevealedAll = false;
      renderReaderView();
    } else {
      const item = getCurrentItem();
      if (item) {
        state.occlusionRevealedAll = false;
        renderAnswerFaceOnly(item.card);
      }
    }
    showToast(next ? '已開啟答案隨機遮擋' : '已關閉答案隨機遮擋', 1600);
  });

  els.btnShuffle.addEventListener('click', () => {
    const next = !state.settings.shuffle;
    updateSettings({ shuffle: next });
    if (state.viewMode === 'reader') exitReaderMode();
    else startSession();
    showToast(next ? '已開啟隨機亂序' : '已切換回原始順序', 1500);
  });

  els.btnReverse.addEventListener('click', () => {
    const next = !state.settings.reverseSides;
    updateSettings({ reverseSides: next });
    if (state.viewMode === 'reader') {
      renderReaderView();
    } else {
      renderCurrentCard({ animateEnter: false });
    }
    showToast(next ? '已反轉：先看答案猜題目' : '已恢復：先看題目猜答案', 1600);
  });

  els.btnStealth.addEventListener('click', () => {
    if (state.stealthActive) exitStealthMode();
    else enterStealthMode();
  });

  els.btnStealthExit.addEventListener('click', exitStealthMode);

  const STEALTH_CORNERS = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
  els.btnStealthCorner.addEventListener('click', () => {
    const cur = state.settings.stealthCorner || 'bottom-right';
    const next = STEALTH_CORNERS[(STEALTH_CORNERS.indexOf(cur) + 1) % STEALTH_CORNERS.length];
    updateSettings({ stealthCorner: next });
    renderStealthCard();
  });

  els.stealthBody.addEventListener('click', (e) => {
    const mask = e.target.closest('.occlude-mask');
    if (mask) {
      e.stopPropagation();
      mask.classList.toggle('is-revealed');
      return;
    }
    flipCard();
  });

  els.btnStealthPrev.addEventListener('click', goPrevCard);
  els.btnStealthNext.addEventListener('click', goNextCard);
  els.btnStealthUnknown.addEventListener('click', () => rateCurrentCard(1));
  els.btnStealthKnown.addEventListener('click', () => rateCurrentCard(3));

  els.btnReader.addEventListener('click', () => {
    if (state.viewMode === 'reader') {
      exitReaderMode();
    } else {
      enterReaderMode();
    }
  });

  els.btnBrowse.addEventListener('click', () => {
    renderBrowseDrawer();
    openOverlay(els.drawerBrowse);
  });

  els.btnTheme.addEventListener('click', () => {
    const current = resolveTheme(state.settings.theme);
    const next = current === 'dark' ? 'light' : 'dark';
    updateSettings({ theme: next });
  });

  els.btnSettings.addEventListener('click', () => {
    openSettings(state.settingsTab || 'decks');
  });

  // .docx Document Reader Toolbar & Interactions
  els.btnReaderBack.addEventListener('click', () => exitReaderMode());
  els.btnReaderOpenFile.addEventListener('click', () => els.fileInput.click());

  els.readerSearch.addEventListener('input', () => {
    state.readerSearch = els.readerSearch.value;
    renderReaderView();
  });

  els.btnReaderOcclusion.addEventListener('click', () => {
    els.btnOcclusion.click();
  });

  els.btnReaderCycleRatio.addEventListener('click', () => {
    els.btnCycleOcclusion.click();
  });

  els.btnReaderFlash.addEventListener('click', () => {
    const next = !state.settings.occlusionAutoFlash;
    updateSettings({ occlusionAutoFlash: next });
    syncOcclusionFlashLoop();
    showToast(next ? '已開啟遮擋自動閃爍' : '已關閉遮擋自動閃爍', 1400);
  });

  els.btnReaderReroll.addEventListener('click', () => {
    state.readerSeed = (state.readerSeed + 7919) >>> 0;
    state.readerRevealedAll = false;
    renderReaderView();
  });

  els.btnReaderReveal.addEventListener('click', () => {
    state.readerRevealedAll = !state.readerRevealedAll;
    renderReaderView();
  });

  els.readerDocBody.addEventListener('click', (e) => {
    const mask = e.target.closest('.occlude-mask');
    if (mask) {
      mask.classList.toggle('is-revealed');
      return;
    }
    const studyBtn = e.target.closest('[data-reader-study]');
    if (studyBtn) {
      exitReaderMode({ cardId: studyBtn.dataset.readerStudy });
    }
  });

  // Flashcard & Occlusion interactions
  els.flashcard.addEventListener('click', (e) => {
    if (els.flashcard.dataset.justSwiped) return;
    if (e.target.closest('button, textarea, input, .card-translation, .typing-panel, .card-photo-wrap')) return;

    const mask = e.target.closest('.occlude-mask');
    if (mask) {
      e.stopPropagation();
      mask.classList.toggle('is-revealed');
      return;
    }

    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return;
    flipCard();
  });

  // Follow-Along Copywork & Recall Typing Handlers
  const setTypingModeActive = (next) => {
    updateSettings({ typingMode: next });
    const item = getCurrentItem();
    if (!item) return;
    if (next && !state.isFlipped) {
      state.isFlipped = true;
      els.flashcard.classList.add('is-flipped');
      els.flashcard.setAttribute('aria-pressed', 'true');
    }
    syncTypingPanel(item.card, { focusInput: next });
  };

  if (els.btnTypeToggle) {
    els.btnTypeToggle.addEventListener('click', () => {
      setTypingModeActive(!state.settings.typingMode);
      closeToolsPopover();
    });
  }

  if (els.btnTypeFront) {
    els.btnTypeFront.addEventListener('click', (e) => {
      e.stopPropagation();
      setTypingModeActive(true);
    });
  }

  if (els.btnTypeBack) {
    els.btnTypeBack.addEventListener('click', (e) => {
      e.stopPropagation();
      setTypingModeActive(!state.settings.typingMode);
    });
  }

  if (els.btnTypingBlind) {
    els.btnTypingBlind.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = !state.settings.typingBlind;
      updateSettings({ typingBlind: next });
      refreshTypingProgress();
      els.typingInput.focus();
    });
  }

  if (els.btnTypingReset) {
    els.btnTypingReset.addEventListener('click', (e) => {
      e.stopPropagation();
      els.typingInput.value = '';
      refreshTypingProgress();
      els.typingInput.focus();
    });
  }

  if (els.typingInput) {
    els.typingInput.addEventListener('compositionstart', () => {
      state.typingComposing = true;
    });
    els.typingInput.addEventListener('compositionend', () => {
      state.typingComposing = false;
      refreshTypingProgress();
    });
    els.typingInput.addEventListener('input', () => {
      refreshTypingProgress();
    });
    els.typingInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        els.typingInput.blur();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !state.typingComposing) {
        const res = refreshTypingProgress();
        if (res.completed) {
          e.preventDefault();
          rateCurrentCard(3);
        }
      }
    });
  }

  // Card Adaptive Photo Upload, Paste & Removal
  const triggerCardPhotoPicker = (e) => {
    e.stopPropagation();
    els.cardPhotoInput.click();
  };
  if (els.btnPhotoFront) els.btnPhotoFront.addEventListener('click', triggerCardPhotoPicker);
  if (els.btnPhotoBack) els.btnPhotoBack.addEventListener('click', triggerCardPhotoPicker);

  if (els.cardPhotoInput) {
    els.cardPhotoInput.addEventListener('change', async () => {
      const file = els.cardPhotoInput.files?.[0];
      els.cardPhotoInput.value = '';
      const item = getCurrentItem();
      if (!file || !item) return;
      const dataUrl = await fileToOptimizedDataUrl(file);
      await saveCardPhoto(item.card.id, dataUrl);
      await renderCardPhoto(item.card);
      showToast('已加入圖片（已自動去背裁切並適應深色模式）');
    });
  }

  const removeCurrentCardPhoto = async (e) => {
    e.stopPropagation();
    const item = getCurrentItem();
    if (!item) return;
    delete item.card.image;
    await deleteCardPhoto(item.card.id);
    await renderCardPhoto(item.card);
    showToast('已移除卡片圖片');
  };
  if (els.btnRemovePhotoFront) els.btnRemovePhotoFront.addEventListener('click', removeCurrentCardPhoto);
  if (els.btnRemovePhotoBack) els.btnRemovePhotoBack.addEventListener('click', removeCurrentCardPhoto);

  window.addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    let imgFile = null;
    for (const it of items) {
      if (it.type && it.type.startsWith('image/')) {
        imgFile = it.getAsFile();
        break;
      }
    }
    if (!imgFile) return;

    if (state.activeOverlay === els.modalMcAdd) {
      e.preventDefault();
      const optUrl = await fileToOptimizedDataUrl(imgFile);
      await previewPendingMcPhoto(optUrl);
      showToast('已貼上截圖並自動裁切白邊');
    } else if (!state.activeOverlay && state.viewMode === 'study') {
      const cur = getCurrentItem();
      if (!cur) return;
      e.preventDefault();
      const optUrl = await fileToOptimizedDataUrl(imgFile);
      await saveCardPhoto(cur.card.id, optUrl);
      await renderCardPhoto(cur.card);
      showToast('已貼上卡片圖片（自動去背裁切）');
    }
  });

  const OCCLUSION_STEPS = [0.25, 0.38, 0.55, 0.75, 0.85, 0.95, 1.0];
  els.btnCycleOcclusion.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = Number(state.settings.occlusionRatio ?? 0.38);
    const idx = OCCLUSION_STEPS.findIndex((r) => Math.abs(r - cur) < 0.03);
    const next = OCCLUSION_STEPS[(idx + 1) % OCCLUSION_STEPS.length];
    updateSettings({ occlusionRatio: next });
    state.occlusionRevealedAll = false;
    state.readerRevealedAll = false;
    if (state.viewMode === 'reader') {
      renderReaderView();
    } else {
      const item = getCurrentItem();
      if (item) renderAnswerFaceOnly(item.card);
    }
    showToast(`遮擋比例：${Math.round(next * 100)}%`, 1200);
  });

  els.btnFlashOcclusion.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = !state.settings.occlusionAutoFlash;
    updateSettings({ occlusionAutoFlash: next });
    syncOcclusionFlashLoop();
    showToast(next ? '已開啟遮擋自動閃爍' : '已關閉遮擋自動閃爍', 1400);
  });

  els.btnRerollOcclusion.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = getCurrentItem();
    if (!item) return;
    state.occlusionSeed = (state.occlusionSeed + 7919) >>> 0;
    state.occlusionRevealedAll = false;
    renderAnswerFaceOnly(item.card);
  });

  els.btnRevealOcclusion.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = getCurrentItem();
    if (!item) return;
    state.occlusionRevealedAll = !state.occlusionRevealedAll;
    els.btnRevealOcclusion.textContent = state.occlusionRevealedAll ? '恢復遮擋' : '全部顯示';
    renderAnswerFaceOnly(item.card);
  });

  els.btnTtsFront.addEventListener('click', (e) => {
    e.stopPropagation();
    speakCurrentSide();
  });

  els.btnTtsBack.addEventListener('click', (e) => {
    e.stopPropagation();
    speakCurrentSide();
  });

  els.btnTranslateFront.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCardTranslation('front');
  });

  els.btnTranslateBack.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCardTranslation('back');
  });

  els.btnStarFront.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleStar();
  });

  els.btnStarBack.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleStar();
  });

  els.btnHint.addEventListener('click', (e) => {
    e.stopPropagation();
    revealHint();
  });

  els.btnPrevCard.addEventListener('click', goPrevCard);
  els.btnNextCard.addEventListener('click', goNextCard);
  els.btnUndo.addEventListener('click', undoLastRating);

  // Simple 2-button ratings
  els.btnUnknown.addEventListener('click', () => rateCurrentCard(1));
  els.btnKnown.addEventListener('click', () => rateCurrentCard(3));

  // SM-2 4-button ratings
  els.ratingSrs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rating]');
    if (!btn) return;
    rateCurrentCard(Number(btn.dataset.rating));
  });

  // Session complete actions
  els.btnReviewMissed.addEventListener('click', () => {
    const deck = getActiveDeck();
    if (!deck) return;
    const missedCards = deck.cards.filter((c) => state.missedIds.has(c.id));
    if (!missedCards.length) return;
    startSession({ customCards: missedCards, forceShuffle: true });
  });

  els.btnRestartShuffle.addEventListener('click', () => startSession({ forceShuffle: true }));
  els.btnRestartNormal.addEventListener('click', () => startSession({ forceShuffle: false }));
  els.btnCompleteDecks.addEventListener('click', () => openSettings('decks'));

  // Empty state actions
  els.btnEmptyShowAll.addEventListener('click', () => {
    state.studyFilter = 'all';
    state.chapterFilter = 'all';
    startSession();
  });

  els.btnEmptyAdd.addEventListener('click', () => {
    openOverlay(els.modalCreator);
  });

  // Close overlays
  els.backdrop.addEventListener('click', closeOverlays);
  document.querySelectorAll('[data-close-overlay]').forEach((btn) => {
    btn.addEventListener('click', closeOverlays);
  });

  // Unified Settings Tabs
  els.settingsTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stab]');
    if (!btn) return;
    switchSettingsTab(btn.dataset.stab);
  });

  // Decks & GitHub actions (inside Settings)
  els.btnSyncGh.addEventListener('click', () => syncFromGitHub());
  els.btnOpenCreator.addEventListener('click', () => openOverlay(els.modalCreator));

  els.btnStudyAllDecks.addEventListener('click', () => {
    state.activeDeckId = ALL_DECKS_ID;
    closeOverlays();
    if (state.viewMode === 'reader') {
      syncTopbarFiltersUI(getActiveDeck());
      renderReaderView();
    } else {
      startSession();
    }
  });

  els.deckList.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-delete-deck]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.deleteDeck;
      if (!confirm('確定要刪除此本機卡組？')) return;
      state.localDecks = state.localDecks.filter((d) => d.id !== id);
      saveLocalDecks(state.localDecks);
      if (state.activeDeckId === id) {
        state.activeDeckId = getAllDecks()[0]?.id || '';
      }
      renderDeckListInSettings();
      if (state.viewMode === 'reader') {
        syncTopbarFiltersUI(getActiveDeck());
        renderReaderView();
      } else {
        startSession();
      }
      showToast('已刪除本機卡組');
      return;
    }

    const item = e.target.closest('[data-select-deck]');
    if (!item) return;
    state.activeDeckId = item.dataset.selectDeck;
    state.chapterFilter = 'all';
    updateSettings({ lastDeckId: state.activeDeckId, lastChapterFilter: 'all', lastCardId: '' });
    closeOverlays();
    if (state.viewMode === 'reader') {
      syncTopbarFiltersUI(getActiveDeck());
      renderReaderView();
    } else {
      startSession();
    }
  });

  // Card browser drawer
  els.browseSearch.addEventListener('input', () => {
    state.browseSearch = els.browseSearch.value;
    renderBrowseDrawer();
  });

  els.browseFilterPills.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bfilter]');
    if (!btn) return;
    state.browseFilter = btn.dataset.bfilter;
    els.browseFilterPills.querySelectorAll('.chip-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderBrowseDrawer();
  });

  els.browseList.addEventListener('click', (e) => {
    const starBtn = e.target.closest('[data-browse-star]');
    if (starBtn) {
      e.stopPropagation();
      toggleStar(starBtn.dataset.browseStar);
      renderBrowseDrawer();
      return;
    }
    const row = e.target.closest('[data-jump-card]');
    if (!row) return;
    jumpToCardInSession(row.dataset.jumpCard);
  });

  const handleExport = (fmt) => {
    const deck = getActiveDeck();
    if (!deck || !deck.cards.length) {
      showToast('沒有可匯出的卡片');
      return;
    }
    const content = exportDeck(deck, fmt);
    const slug = (deck.title || 'flashcards')
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'flashcards';
    downloadTextFile(`${slug}.${fmt}`, content);
    showToast(`已匯出 ${slug}.${fmt}`);
  };

  els.btnExportMd.addEventListener('click', () => handleExport('md'));
  els.btnExportCsv.addEventListener('click', () => handleExport('csv'));
  els.btnExportJson.addEventListener('click', () => handleExport('json'));

  els.btnResetDeckProgress.addEventListener('click', () => {
    const deck = getActiveDeck();
    if (!deck) return;
    if (!confirm(`確定要重設「${deck.title}」的學習進度嗎？（星號標記會保留）`)) return;
    for (const c of deck.cards) {
      const prev = getProgress(c.id);
      state.progressMap[c.id] = { ...defaultCardProgress(), starred: Boolean(prev.starred) };
    }
    saveProgressMap(state.progressMap);
    renderBrowseDrawer();
    startSession();
    showToast('已重設本卡組學習進度');
  });

  // Creator modal tabs
  els.modalCreator.querySelectorAll('.tab-btn').forEach((tab) => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      els.modalCreator.querySelectorAll('.tab-btn').forEach((t) => {
        t.classList.toggle('active', t === tab);
        t.setAttribute('aria-selected', String(t === tab));
      });
      els.modalCreator.querySelectorAll('.tab-panel').forEach((p) => {
        p.classList.toggle('hidden', p.dataset.panel !== name);
      });
    });
  });

  els.creatorContent.addEventListener('input', updateCreatorPreview);
  els.creatorFilename.addEventListener('input', updateCreatorPreview);

  els.btnCreatorSaveLocal.addEventListener('click', () => {
    const built = buildCreatorDeckObject();
    if (!built) return;
    saveLocalDeckAndStudy(built.deck);
  });

  els.btnCreatorDownload.addEventListener('click', () => {
    const built = buildCreatorDeckObject();
    if (!built) return;
    const ext = built.filename.split('.').pop().toLowerCase();
    const out = ['md', 'csv', 'json'].includes(ext)
      ? exportDeck(built.deck, ext)
      : built.rawContent;
    downloadTextFile(built.filename, out);
    showToast(`已下載 ${built.filename}，可直接上傳至 GitHub decks/`);
  });

  els.btnCreatorUploadGh.addEventListener('click', async () => {
    const built = buildCreatorDeckObject();
    if (!built) return;
    const token = loadGithubToken();
    const config = resolveRepoConfig(state.settings);

    if (!token) {
      showToast('尚未設定 GitHub Token — 已開啟 GitHub 上傳頁面，或可於「設置 → 卡組與 GitHub」填入 Token', 4200);
      window.open(getGitHubUploadUrl(config), '_blank', 'noopener,noreferrer');
      return;
    }

    els.btnCreatorUploadGh.disabled = true;
    els.btnCreatorUploadGh.textContent = '上傳中...';
    try {
      const ext = built.filename.split('.').pop().toLowerCase();
      const content = ['md', 'csv', 'json'].includes(ext)
        ? exportDeck(built.deck, ext)
        : built.rawContent;
      await uploadDeckToGitHub({
        config,
        token,
        filename: built.filename,
        content
      });
      showToast(`已成功上傳 ${built.filename} 至 GitHub！正在同步...`, 3000);
      closeOverlays();
      await syncFromGitHub({ silent: true });
    } catch (err) {
      showToast(err.message || '上傳失敗', 3500);
    } finally {
      els.btnCreatorUploadGh.disabled = false;
      els.btnCreatorUploadGh.textContent = '直接上傳至 GitHub decks/';
    }
  });

  // File picker & dropzone inside modal
  els.btnPickFiles.addEventListener('click', () => els.fileInput.click());
  els.fileDropzone.addEventListener('click', (e) => {
    if (e.target !== els.btnPickFiles) els.fileInput.click();
  });
  els.fileInput.addEventListener('change', () => {
    importLocalFiles(els.fileInput.files);
    els.fileInput.value = '';
  });

  els.fileDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.fileDropzone.classList.add('is-over');
  });
  els.fileDropzone.addEventListener('dragleave', () => {
    els.fileDropzone.classList.remove('is-over');
  });
  els.fileDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.fileDropzone.classList.remove('is-over');
    importLocalFiles(e.dataTransfer.files);
  });

  els.modalCreator.querySelectorAll('.copy-sample-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sample = SAMPLE_TEMPLATES[btn.dataset.sample];
      if (!sample) return;
      try {
        await navigator.clipboard.writeText(sample);
        showToast('已複製格式範例');
      } catch {
        showToast('無法存取剪貼簿，請手動選取複製');
      }
    });
  });

  // Settings Study, Occlusion & TTS bindings
  els.setTheme.addEventListener('change', () => updateSettings({ theme: els.setTheme.value }));
  if (els.setWallpaper) {
    els.setWallpaper.addEventListener('change', () => updateSettings({ wallpaper: els.setWallpaper.value }));
  }
  if (els.setTypingMode) {
    els.setTypingMode.addEventListener('change', () => {
      const next = els.setTypingMode.checked;
      updateSettings({ typingMode: next });
      const cur = getCurrentItem();
      if (cur) syncTypingPanel(cur.card, { focusInput: false });
    });
  }
  if (els.setPhotoAutocrop) {
    els.setPhotoAutocrop.addEventListener('change', () => {
      updateSettings({ photoAutoCrop: els.setPhotoAutocrop.checked });
    });
  }
  if (els.setPhotoAdaptDark) {
    els.setPhotoAdaptDark.addEventListener('change', () => {
      updateSettings({ photoAdaptDark: els.setPhotoAdaptDark.checked });
    });
  }
  els.setRatingMode.addEventListener('change', () => updateSettings({ ratingMode: els.setRatingMode.value }));
  els.setFontSize.addEventListener('change', () => updateSettings({ fontSize: els.setFontSize.value }));
  els.setHideMastery.addEventListener('change', () => updateSettings({ hideMastery: els.setHideMastery.checked }));
  els.setShowAnswerDirectly.addEventListener('change', () => {
    updateSettings({ showAnswerDirectly: els.setShowAnswerDirectly.checked });
    renderCurrentCard();
  });
  els.setRequeue.addEventListener('change', () => updateSettings({ requeueUnknown: els.setRequeue.checked }));
  els.setShortcuts.addEventListener('change', () => updateSettings({ showShortcuts: els.setShortcuts.checked }));

  els.setOcclusion.addEventListener('change', () => {
    updateSettings({ answerOcclusion: els.setOcclusion.checked });
    if (state.viewMode === 'reader') {
      state.readerRevealedAll = false;
      renderReaderView();
    } else {
      const item = getCurrentItem();
      if (item) {
        state.occlusionRevealedAll = false;
        renderAnswerFaceOnly(item.card);
      }
    }
  });

  els.occlusionRatioPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ratio]');
    if (!btn) return;
    updateSettings({ occlusionRatio: Number(btn.dataset.ratio) });
    if (state.viewMode === 'reader') {
      state.readerRevealedAll = false;
      renderReaderView();
    } else {
      const item = getCurrentItem();
      if (item && state.settings.answerOcclusion) {
        renderAnswerFaceOnly(item.card);
      }
    }
  });

  els.setOcclusionFlash.addEventListener('change', () => {
    updateSettings({ occlusionAutoFlash: els.setOcclusionFlash.checked });
    syncOcclusionFlashLoop();
  });

  els.setOcclusionRandomFlash.addEventListener('change', () => {
    updateSettings({ occlusionRandomFlash: els.setOcclusionRandomFlash.checked });
    syncOcclusionFlashLoop();
  });

  els.flashCountPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fcount]');
    if (!btn) return;
    updateSettings({ occlusionFlashCount: btn.dataset.fcount });
    syncOcclusionFlashLoop();
  });

  els.setFlashDuration.addEventListener('input', () => {
    updateSettings({ occlusionFlashDurationMs: Number(els.setFlashDuration.value) });
    syncOcclusionFlashLoop();
  });
  els.flashDurationPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fdur]');
    if (!btn) return;
    updateSettings({ occlusionFlashDurationMs: Number(btn.dataset.fdur) });
    syncOcclusionFlashLoop();
  });

  els.setFlashInterval.addEventListener('input', () => {
    updateSettings({ occlusionFlashIntervalMs: Number(els.setFlashInterval.value) });
    syncOcclusionFlashLoop();
  });
  els.flashIntervalPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fint]');
    if (!btn) return;
    updateSettings({ occlusionFlashIntervalMs: Number(btn.dataset.fint) });
    syncOcclusionFlashLoop();
  });

  els.setSpeechLang.addEventListener('change', () => updateSettings({ speechLang: els.setSpeechLang.value }));

  els.setSpeechRate.addEventListener('input', () => {
    updateSettings({ speechRate: Number(els.setSpeechRate.value) });
  });
  els.ratePresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rate]');
    if (!btn) return;
    updateSettings({ speechRate: Number(btn.dataset.rate) });
  });

  els.setSpeechPitch.addEventListener('input', () => {
    updateSettings({ speechPitch: Number(els.setSpeechPitch.value) });
  });
  els.pitchPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pitch]');
    if (!btn) return;
    updateSettings({ speechPitch: Number(btn.dataset.pitch) });
  });

  els.setProtectBgAudio.addEventListener('change', () => {
    const enabled = els.setProtectBgAudio.checked;
    if (enabled) stopSpeaking();
    updateSettings({ protectBgAudio: enabled });
    showToast(enabled ? '已開啟聽歌保護：網頁將保持完全靜音' : '已恢復網頁語音功能', 2200);
  });

  els.setSpeechVolume.addEventListener('input', () => {
    updateSettings({ speechVolume: Number(els.setSpeechVolume.value) });
  });

  els.pausePresets.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pause]');
    if (!btn) return;
    updateSettings({ speechPauseMs: Number(btn.dataset.pause) });
  });

  els.btnTestTts.addEventListener('click', () => {
    if (state.settings.protectBgAudio) {
      showToast('目前已開啟「聽歌保護模式」，請先關閉再試聽語音', 2400);
      return;
    }
    if (!isTtsSupported()) {
      showToast('此瀏覽器不支援語音朗讀');
      return;
    }
    const item = getCurrentItem();
    const sample = item
      ? item.card.front
      : 'Active recall strengthens memory. 主動回想讓記憶更深刻。';
    speakText(sample, {
      lang: state.settings.speechLang,
      rate: state.settings.speechRate,
      pitch: state.settings.speechPitch,
      pauseMs: state.settings.speechPauseMs,
      volume: state.settings.speechVolume
    });
  });

  els.setAutoSpeakFront.addEventListener('change', () => updateSettings({ autoSpeakFront: els.setAutoSpeakFront.checked }));
  els.setAutoSpeakBack.addEventListener('change', () => updateSettings({ autoSpeakBack: els.setAutoSpeakBack.checked }));

  els.btnSaveGhConfig.addEventListener('click', async () => {
    updateSettings({
      githubOwner: els.setGhOwner.value.trim(),
      githubRepo: els.setGhRepo.value.trim(),
      githubBranch: els.setGhBranch.value.trim() || 'main',
      githubFolder: els.setGhFolder.value.trim() || 'decks'
    });
    saveGithubToken(els.setGhToken.value.trim());
    await syncFromGitHub();
  });

  els.btnBackupExport.addEventListener('click', () => {
    const json = exportBackupData();
    downloadTextFile(`mono-cards-backup-${todayKey()}.json`, json, 'application/json');
    showToast('已匯出學習進度備份');
  });

  els.btnBackupImport.addEventListener('click', () => els.backupFileInput.click());
  els.backupFileInput.addEventListener('change', async () => {
    const file = els.backupFileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importBackupData(text);
      state.progressMap = loadProgressMap();
      state.localDecks = loadLocalDecks().map((d) => hydrateDeck({ ...d, source: 'local' }));
      renderStatsInSettings();
      renderDeckListInSettings();
      startSession();
      showToast('已還原學習進度與本機卡組');
    } catch (err) {
      showToast(err.message || '備份檔案格式錯誤', 3200);
    } finally {
      els.backupFileInput.value = '';
    }
  });

  // Full-window drag & drop file import
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth += 1;
    els.dragOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dragOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    els.dragOverlay.classList.add('hidden');
    importLocalFiles(e.dataTransfer.files);
  });

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (state.settings.theme === 'system') applySettingsToUI();
    });
  }

  // Global Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllPopovers();
      if (state.stealthActive) {
        e.preventDefault();
        exitStealthMode();
        return;
      }
      if (state.activeOverlay) {
        e.preventDefault();
        closeOverlays();
      }
      return;
    }

    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (state.activeOverlay) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();
    if (key === 'q') {
      e.preventDefault();
      els.btnMc.click();
      return;
    }

    if (state.viewMode === 'mc') {
      const mapMc = { a: 'A', b: 'B', c: 'C', d: 'D', 1: 'A', 2: 'B', 3: 'C', 4: 'D' };
      if (mapMc[key]) {
        e.preventDefault();
        selectMcOption(mapMc[key]);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        els.btnMcPrev.click();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        els.btnMcNext.click();
      }
      return;
    }

    const isSrs = state.settings.ratingMode === 'srs';

    if (e.code === 'Space' || e.key === 'Enter') {
      if (getCurrentItem()) {
        e.preventDefault();
        flipCard();
      }
    } else if (e.key === 'ArrowLeft' || key === '1') {
      if (getCurrentItem()) {
        e.preventDefault();
        rateCurrentCard(1);
      }
    } else if (e.key === 'ArrowRight' || key === '2') {
      if (getCurrentItem()) {
        e.preventDefault();
        rateCurrentCard(isSrs ? 2 : 3);
      }
    } else if (key === '3' && isSrs) {
      if (getCurrentItem()) {
        e.preventDefault();
        rateCurrentCard(3);
      }
    } else if (key === '4' && isSrs) {
      if (getCurrentItem()) {
        e.preventDefault();
        rateCurrentCard(4);
      }
    } else if (key === 'y') {
      e.preventDefault();
      if (els.btnTypeBack) els.btnTypeBack.click();
    } else if (key === 'o') {
      e.preventDefault();
      els.btnOcclusion.click();
    } else if (key === 'r') {
      e.preventDefault();
      speakCurrentSide();
    } else if (key === 'g') {
      e.preventDefault();
      toggleCardTranslation(state.isFlipped ? 'back' : 'front');
    } else if (key === 's') {
      e.preventDefault();
      toggleStar();
    } else if (key === 'h') {
      e.preventDefault();
      revealHint();
    } else if (key === 'z') {
      e.preventDefault();
      undoLastRating();
    } else if (key === 'x') {
      e.preventDefault();
      els.btnShuffle.click();
    } else if (key === 'v') {
      e.preventDefault();
      els.btnReverse.click();
    } else if (key === 'm') {
      e.preventDefault();
      els.btnStealth.click();
    } else if (key === 'w') {
      e.preventDefault();
      els.btnReader.click();
    } else if (key === 'b') {
      e.preventDefault();
      els.btnBrowse.click();
    } else if (key === 'd') {
      e.preventDefault();
      openSettings('decks');
    } else if (key === 't') {
      e.preventDefault();
      els.btnTheme.click();
    } else if (key === ',') {
      e.preventDefault();
      openSettings('study');
    } else if (e.key === '?') {
      e.preventDefault();
      openOverlay(els.modalShortcuts);
    }
  });
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  initWallpaper(els.wallpaperCanvas, {
    mode: state.settings.wallpaper || 'mist',
    theme: resolveTheme(state.settings.theme)
  });
  applySettingsToUI();
  bindEvents();
  setupTouchGestures();
  initialLoadDecks();
}

init();
