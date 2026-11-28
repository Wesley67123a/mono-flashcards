/**
 * Mono Cards — Main Application Controller
 * Minimalist monochrome flashcard study app with GitHub decks sync,
 * active recall, SM-2 spaced repetition, TTS, keyboard shortcuts, and touch swipe.
 */

import { parseDeckContent, exportDeck, isSupportedDeckFile, titleFromFilename } from './parser.js';
import { parseDocxArrayBuffer } from './docx.js';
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
import { isTtsSupported, speakText, stopSpeaking } from './tts.js';
import {
  resolveRepoConfig,
  getGitHubUploadUrl,
  hydrateDeck,
  loadDecksFromManifest,
  syncDecksFromGitHubApi,
  uploadDeckToGitHub
} from './github.js';

const ALL_DECKS_ID = '__ALL__';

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

  // Active study session
  queue: [],            // array of { card, isRetry }
  sessionTotal: 0,
  completedIds: new Set(),
  missedIds: new Set(),
  firstSeenIds: new Set(),
  firstTryKnownIds: new Set(),
  isFlipped: false,
  hintRevealed: false,
  isAnimatingAdvance: false,
  undoStack: [],

  // Overlay state
  activeOverlay: null
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const els = {
  root: document.documentElement,
  btnDecks: $('btn-decks'),
  currentDeckName: $('current-deck-name'),
  chapterFilter: $('chapter-filter'),
  studyFilter: $('study-filter'),
  btnShuffle: $('btn-shuffle'),
  btnReverse: $('btn-reverse'),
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

  sourceLabel: $('source-label'),
  cardStatusLabel: $('card-status-label'),
  retryBadge: $('retry-badge'),
  btnUndo: $('btn-undo'),

  cardScene: $('card-scene'),
  flashcard: $('flashcard'),
  frontSideLabel: $('front-side-label'),
  backSideLabel: $('back-side-label'),
  frontTags: $('front-tags'),
  backTags: $('back-tags'),
  btnStarFront: $('btn-star-front'),
  btnStarBack: $('btn-star-back'),
  btnTtsFront: $('btn-tts-front'),
  btnTtsBack: $('btn-tts-back'),
  cardFrontContent: $('card-front-content'),
  cardBackContent: $('card-back-content'),
  cardHintWrap: $('card-hint-wrap'),
  btnHint: $('btn-hint'),
  cardHintText: $('card-hint-text'),
  cardBackHint: $('card-back-hint'),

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
  drawerDecks: $('drawer-decks'),
  drawerStreakLabel: $('drawer-streak-label'),
  ghRepoLabel: $('gh-repo-label'),
  ghFolderLabel: $('gh-folder-label'),
  btnSyncGh: $('btn-sync-gh'),
  linkUploadGh: $('link-upload-gh'),
  btnOpenCreator: $('btn-open-creator'),
  btnStudyAllDecks: $('btn-study-all-decks'),
  deckList: $('deck-list'),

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

  modalSettings: $('modal-settings'),
  statsStreak: $('stats-streak'),
  statsToday: $('stats-today'),
  statsMastered: $('stats-mastered'),
  statsDue: $('stats-due'),
  activityBars: $('activity-bars'),
  setTheme: $('set-theme'),
  setRatingMode: $('set-rating-mode'),
  setFontSize: $('set-font-size'),
  setRequeue: $('set-requeue'),
  setShortcuts: $('set-shortcuts'),
  setSpeechLang: $('set-speech-lang'),
  setSpeechRate: $('set-speech-rate'),
  speechRateVal: $('speech-rate-val'),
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

/**
 * Render safe lightweight Markdown (inline code, bold, italic).
 */
function renderCardMarkdown(raw) {
  return String(raw ?? '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (/^\*[^*\s].*[^*]$/.test(trimmed) && !/\*[^*]+\*/.test(trimmed)) {
        return `<span class="card-citation">${escapeHtml(trimmed.slice(1).trim())}</span>`;
      }
      return escapeHtml(line)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    })
    .join('\n');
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

  // Theme icon reflects what clicking it switches TO
  els.iconMoon.classList.toggle('hidden', effectiveTheme === 'dark');
  els.iconSun.classList.toggle('hidden', effectiveTheme !== 'dark');

  // Topbar toggle states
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
  els.setRequeue.checked = Boolean(s.requeueUnknown);
  els.setShortcuts.checked = Boolean(s.showShortcuts);
  els.setSpeechLang.value = s.speechLang;
  els.setSpeechRate.value = String(s.speechRate);
  els.speechRateVal.textContent = `${Number(s.speechRate).toFixed(1)}x`;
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

function syncChapterFilterUI(deck) {
  const sections = Array.isArray(deck?.sections) ? deck.sections : [];
  if (sections.length <= 1) {
    state.chapterFilter = 'all';
    els.chapterFilter.classList.add('hidden');
    els.chapterFilter.innerHTML = '<option value="all">全部章節</option>';
    return;
  }

  // Count cards per chapter
  const counts = new Map();
  for (const c of deck.cards) {
    if (c.section) counts.set(c.section, (counts.get(c.section) || 0) + 1);
  }

  if (state.chapterFilter !== 'all' && !sections.includes(state.chapterFilter)) {
    state.chapterFilter = 'all';
  }

  els.chapterFilter.innerHTML = [
    `<option value="all">全部章節 (${deck.cards.length})</option>`,
    ...sections.map((sec) => {
      const cnt = counts.get(sec) || 0;
      return `<option value="${escapeHtml(sec)}">${escapeHtml(sec)} (${cnt})</option>`;
    })
  ].join('');
  els.chapterFilter.value = state.chapterFilter;
  els.chapterFilter.classList.remove('hidden');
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

function startSession({ customCards = null, forceShuffle = null } = {}) {
  stopSpeaking();
  const deck = getActiveDeck();
  if (!deck) {
    els.currentDeckName.textContent = '尚無卡組';
    els.chapterFilter.classList.add('hidden');
    renderEmptyState('尚無記憶卡', '點擊「新增或上傳卡組」，或在 GitHub 倉庫的 decks/ 資料夾加入 .docx / .md / .csv / .json 檔案。', false);
    return;
  }

  const deckChanged = state.activeDeckId !== deck.id;
  state.activeDeckId = deck.id;
  if (deckChanged) {
    state.chapterFilter = 'all';
  }
  if (state.settings.lastDeckId !== deck.id) {
    updateSettings({ lastDeckId: deck.id });
  }
  els.currentDeckName.textContent = deck.title;
  syncChapterFilterUI(deck);

  const baseCards = customCards || filterCards(deck.cards, state.studyFilter, state.chapterFilter);
  const shouldShuffle = forceShuffle !== null ? forceShuffle : state.settings.shuffle;
  const ordered = shouldShuffle ? shuffleArray(baseCards) : [...baseCards];

  state.queue = ordered.map((card) => ({ card, isRetry: false }));
  state.sessionTotal = ordered.length;
  state.completedIds = new Set();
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
    renderEmptyState(title, sub, state.studyFilter !== 'all');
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
  const completed = state.completedIds.size;

  if (total === 0) {
    els.progressFill.style.width = '0%';
    els.progressCounter.textContent = '0 / 0';
    els.progressTrack.setAttribute('aria-valuenow', '0');
    return;
  }

  const isDone = state.queue.length === 0;
  const currentStep = isDone ? total : Math.min(completed + 1, total);
  const pct = Math.round((currentStep / total) * 100);

  els.progressFill.style.width = `${pct}%`;
  els.progressCounter.textContent = `${currentStep} / ${total}`;
  els.progressTrack.setAttribute('aria-valuenow', String(pct));
}

function renderCurrentCard({ animateEnter = false, autoSpeak = false } = {}) {
  const item = getCurrentItem();
  updateProgressBar();

  if (!item) {
    renderCompleteScreen();
    return;
  }

  const { card, isRetry } = item;
  const progress = getProgress(card.id);
  const reversed = state.settings.reverseSides;
  const frontText = reversed ? card.back : card.front;
  const backText = reversed ? card.front : card.back;

  // Source chip & status above card
  const activeDeck = getActiveDeck();
  if (activeDeck && activeDeck.id === ALL_DECKS_ID) {
    els.sourceLabel.textContent = `${activeDeck.sourceCount} 份資料 · ${card.deckTitle || ''}`;
  } else if (card.section) {
    els.sourceLabel.textContent = card.section;
  } else {
    els.sourceLabel.textContent = `1 份資料`;
  }

  const statusMap = { new: '新卡片', learning: '學習中', mastered: '已熟記' };
  els.cardStatusLabel.textContent = statusMap[getCardStatus(progress)];
  els.retryBadge.classList.toggle('hidden', !isRetry);
  els.btnUndo.classList.toggle('hidden', state.undoStack.length === 0);

  // Side labels
  els.frontSideLabel.textContent = reversed ? '答案面（反轉）' : '問題';
  els.backSideLabel.textContent = reversed ? '問題面（反轉）' : '答案';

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

  // Card text + dynamic typography class
  els.cardFrontContent.className = `card-content ${getCardSizeClass(frontText)}`;
  els.cardFrontContent.innerHTML = renderCardMarkdown(frontText);

  els.cardBackContent.className = `card-content ${getCardSizeClass(backText)}`;
  els.cardBackContent.innerHTML = renderCardMarkdown(backText);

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

  // Reset flip instantaneously without leaking next answer
  state.isFlipped = false;
  els.cardScene.classList.remove('card-exit-left', 'card-exit-right', 'card-enter');
  els.flashcard.classList.add('is-resetting');
  els.flashcard.classList.remove('is-flipped');
  els.flashcard.style.transform = '';
  els.flashcard.setAttribute('aria-pressed', 'false');
  void els.flashcard.offsetWidth; // force reflow
  els.flashcard.classList.remove('is-resetting');

  if (animateEnter) {
    els.cardScene.classList.add('card-enter');
  }

  // SRS 4-button dynamic interval labels
  els.srsInt1.textContent = previewIntervalLabel(progress, 1);
  els.srsInt2.textContent = previewIntervalLabel(progress, 2);
  els.srsInt3.textContent = previewIntervalLabel(progress, 3);
  els.srsInt4.textContent = previewIntervalLabel(progress, 4);

  // TTS button visibility
  const ttsOk = isTtsSupported();
  els.btnTtsFront.classList.toggle('hidden', !ttsOk);
  els.btnTtsBack.classList.toggle('hidden', !ttsOk);

  if (autoSpeak && ttsOk) {
    speakCurrentSide();
  }
}

function flipCard() {
  if (state.isAnimatingAdvance || !getCurrentItem()) return;
  stopSpeaking();
  state.isFlipped = !state.isFlipped;
  els.flashcard.classList.toggle('is-flipped', state.isFlipped);
  els.flashcard.setAttribute('aria-pressed', String(state.isFlipped));

  if (state.isFlipped && state.settings.autoSpeakBack && isTtsSupported()) {
    speakCurrentSide();
  }
}

function revealHint() {
  const item = getCurrentItem();
  if (!item || !item.card.hint || state.isFlipped) return;
  state.hintRevealed = true;
  els.btnHint.classList.add('hidden');
  els.cardHintText.classList.remove('hidden');
}

function speakCurrentSide() {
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

/**
 * Rate the current card:
 *   1 = 不知道 / 重來
 *   2 = 困難
 *   3 = 知道 / 良好
 *   4 = 簡單
 */
function rateCurrentCard(rating) {
  const item = getCurrentItem();
  if (!item || state.isAnimatingAdvance) return;

  stopSpeaking();
  const { card } = item;
  const prevProgress = getProgress(card.id);

  // Push snapshot for Undo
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

  // First-try tracking
  if (!state.firstSeenIds.has(card.id)) {
    state.firstSeenIds.add(card.id);
    if (rating >= 2) {
      state.firstTryKnownIds.add(card.id);
    }
  }

  // Update SM-2 schedule & daily activity
  const nextProgress = scheduleReview(prevProgress, rating);
  updateCardProgress(card.id, nextProgress);
  recordReviewActivity(1);

  // Advance queue
  state.queue.shift();
  const isUnknown = rating <= 1;

  if (isUnknown) {
    state.missedIds.add(card.id);
    if (state.settings.requeueUnknown) {
      // Insert 3 cards later (or at end of queue) for spaced active recall within session
      const insertIdx = Math.min(3, state.queue.length);
      state.queue.splice(insertIdx, 0, { card, isRetry: true });
      showToast('已排入稍後重考', 1300);
    } else {
      state.completedIds.add(card.id);
    }
  } else {
    state.completedIds.add(card.id);
  }

  // Smooth directional slide-out before rendering next card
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
// Overlays (Drawers & Modals)
// ============================================================================

function openOverlay(el) {
  closeOverlays();
  state.activeOverlay = el;
  els.backdrop.classList.remove('hidden');
  el.classList.remove('hidden');
}

function closeOverlays() {
  for (const el of [els.drawerDecks, els.drawerBrowse, els.modalCreator, els.modalSettings, els.modalShortcuts]) {
    el.classList.add('hidden');
  }
  els.backdrop.classList.add('hidden');
  state.activeOverlay = null;
}

// ============================================================================
// Decks Drawer & GitHub Sync
// ============================================================================

function renderDecksDrawer() {
  const streak = computeStreak();
  els.drawerStreakLabel.textContent = `連續學習 ${streak} 天`;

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
    renderDecksDrawer();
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
  // 1. Load saved local decks
  const savedLocal = loadLocalDecks();
  state.localDecks = savedLocal.map((d) => hydrateDeck({ ...d, source: 'local' }));

  // 2. Load deployed decks/manifest.json first (instant & zero rate limit)
  const config = resolveRepoConfig(state.settings);
  let loaded = [];
  try {
    loaded = await loadDecksFromManifest(config.folder);
  } catch {
    // Fallback to live GitHub API if manifest isn't present (e.g., custom external repo)
    try {
      loaded = await syncDecksFromGitHubApi(config, loadGithubToken());
    } catch {
      loaded = [];
    }
  }
  state.githubDecks = loaded;

  // Restore last studied deck if available
  const all = getAllDecks();
  const preferred = state.settings.lastDeckId;
  if (preferred === ALL_DECKS_ID && all.length > 0) {
    state.activeDeckId = ALL_DECKS_ID;
  } else if (preferred && all.some((d) => d.id === preferred)) {
    state.activeDeckId = preferred;
  } else {
    state.activeDeckId = all[0]?.id || '';
  }

  renderDecksDrawer();
  startSession();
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
  const idx = deck.cards.findIndex((c) => c.id === cardId);
  if (idx === -1) return;

  // Put selected card at front of session followed by the rest of the deck
  const rotated = [...deck.cards.slice(idx), ...deck.cards.slice(0, idx)];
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
  els.studyFilter.value = 'all';
  renderDecksDrawer();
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
    els.studyFilter.value = 'all';
    renderDecksDrawer();
    closeOverlays();
    startSession();
    showToast(`已匯入 ${importedCount} 份卡組`);
  }
}

// ============================================================================
// Settings & Stats Modal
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
    if (e.target.closest('button')) return;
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
      // Suppress trailing click event after swipe
      els.flashcard.dataset.justSwiped = '1';
      setTimeout(() => {
        delete els.flashcard.dataset.justSwiped;
      }, 60);
    }
  });
}

// ============================================================================
// Event Wiring
// ============================================================================

function bindEvents() {
  // Topbar controls
  els.btnDecks.addEventListener('click', () => {
    renderDecksDrawer();
    openOverlay(els.drawerDecks);
  });

  els.chapterFilter.addEventListener('change', () => {
    state.chapterFilter = els.chapterFilter.value;
    startSession();
  });

  els.studyFilter.addEventListener('change', () => {
    state.studyFilter = els.studyFilter.value;
    startSession();
  });

  els.btnShuffle.addEventListener('click', () => {
    const next = !state.settings.shuffle;
    updateSettings({ shuffle: next });
    startSession();
    showToast(next ? '已開啟隨機亂序' : '已切換回原始順序', 1500);
  });

  els.btnReverse.addEventListener('click', () => {
    const next = !state.settings.reverseSides;
    updateSettings({ reverseSides: next });
    renderCurrentCard({ animateEnter: false });
    showToast(next ? '已反轉：先看答案猜題目' : '已恢復：先看題目猜答案', 1600);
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
    renderStatsInSettings();
    applySettingsToUI();
    openOverlay(els.modalSettings);
  });

  // Flashcard interactions
  els.flashcard.addEventListener('click', (e) => {
    if (els.flashcard.dataset.justSwiped) return;
    if (e.target.closest('button')) return;
    // Allow text selection without unintended flip
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return;
    flipCard();
  });

  els.btnTtsFront.addEventListener('click', (e) => {
    e.stopPropagation();
    speakCurrentSide();
  });

  els.btnTtsBack.addEventListener('click', (e) => {
    e.stopPropagation();
    speakCurrentSide();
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

  els.btnRestartShuffle.addEventListener('click', () => {
    startSession({ forceShuffle: true });
  });

  els.btnRestartNormal.addEventListener('click', () => {
    startSession({ forceShuffle: false });
  });

  els.btnCompleteDecks.addEventListener('click', () => {
    renderDecksDrawer();
    openOverlay(els.drawerDecks);
  });

  // Empty state actions
  els.btnEmptyShowAll.addEventListener('click', () => {
    state.studyFilter = 'all';
    state.chapterFilter = 'all';
    els.studyFilter.value = 'all';
    els.chapterFilter.value = 'all';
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

  // Decks drawer actions
  els.btnSyncGh.addEventListener('click', () => syncFromGitHub());

  els.btnOpenCreator.addEventListener('click', () => {
    openOverlay(els.modalCreator);
  });

  els.btnStudyAllDecks.addEventListener('click', () => {
    state.activeDeckId = ALL_DECKS_ID;
    closeOverlays();
    startSession();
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
      renderDecksDrawer();
      startSession();
      showToast('已刪除本機卡組');
      return;
    }

    const item = e.target.closest('[data-select-deck]');
    if (!item) return;
    state.activeDeckId = item.dataset.selectDeck;
    closeOverlays();
    startSession();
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
      showToast('尚未設定 GitHub Token — 已開啟 GitHub 上傳頁面，或可於「設定」填入 Token 直接上傳', 4200);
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

  // Copy sample buttons in Format Guide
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

  // Settings modal bindings
  els.setTheme.addEventListener('change', () => updateSettings({ theme: els.setTheme.value }));
  els.setRatingMode.addEventListener('change', () => updateSettings({ ratingMode: els.setRatingMode.value }));
  els.setFontSize.addEventListener('change', () => updateSettings({ fontSize: els.setFontSize.value }));
  els.setRequeue.addEventListener('change', () => updateSettings({ requeueUnknown: els.setRequeue.checked }));
  els.setShortcuts.addEventListener('change', () => updateSettings({ showShortcuts: els.setShortcuts.checked }));
  els.setSpeechLang.addEventListener('change', () => updateSettings({ speechLang: els.setSpeechLang.value }));
  els.setSpeechRate.addEventListener('input', () => {
    const rate = Number(els.setSpeechRate.value);
    els.speechRateVal.textContent = `${rate.toFixed(1)}x`;
    updateSettings({ speechRate: rate });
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
    closeOverlays();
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
      renderDecksDrawer();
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

  // Listen for OS theme changes when set to 'system'
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (state.settings.theme === 'system') applySettingsToUI();
    });
  }

  // Global Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.activeOverlay) {
        e.preventDefault();
        closeOverlays();
      }
      return;
    }

    // Ignore shortcuts when typing in inputs or when an overlay is open
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (state.activeOverlay) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();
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
    } else if (key === 'r') {
      e.preventDefault();
      speakCurrentSide();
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
    } else if (key === 'b') {
      e.preventDefault();
      els.btnBrowse.click();
    } else if (key === 'd') {
      e.preventDefault();
      els.btnDecks.click();
    } else if (key === 't') {
      e.preventDefault();
      els.btnTheme.click();
    } else if (key === ',') {
      e.preventDefault();
      els.btnSettings.click();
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
  applySettingsToUI();
  bindEvents();
  setupTouchGestures();
  initialLoadDecks();
}

init();
