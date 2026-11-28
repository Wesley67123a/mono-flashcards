/**
 * SM-2 Spaced Repetition engine & deterministic card ID generator.
 * Stable IDs ensure progress survives line reordering or edits in GitHub deck files.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Fast deterministic FNV-1a hash for generating stable card keys.
 */
export function hashString(str) {
  let hash = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Generate a stable card ID scoped to its deck.
 */
export function makeCardId(deckId, front, indexFallback = 0) {
  const norm = String(front || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return `${deckId}::${hashString(norm || `idx-${indexFallback}`)}`;
}

/**
 * Default progress record for a brand-new card.
 */
export function defaultCardProgress() {
  return {
    reps: 0,
    interval: 0,      // days
    ease: 2.5,
    due: 0,           // timestamp ms (0 = new / due immediately)
    lapses: 0,
    knownCount: 0,
    unknownCount: 0,
    starred: false,
    lastReviewed: 0,
    lastRating: null  // 1=again, 2=hard, 3=good, 4=easy
  };
}

/**
 * Classify card mastery status for filtering & subtle UI indicators.
 * Returns: 'new' | 'learning' | 'mastered'
 */
export function getCardStatus(progress) {
  if (!progress || (progress.reps === 0 && progress.knownCount === 0 && progress.unknownCount === 0)) {
    return 'new';
  }
  if (progress.reps >= 2 && progress.interval >= 4) {
    return 'mastered';
  }
  return 'learning';
}

export function isCardDue(progress, now = Date.now()) {
  if (!progress || !progress.due) return true;
  return progress.due <= now;
}

/**
 * Apply SM-2 review rating.
 * rating:
 *   1 = 不知道 / 重來 (Again)
 *   2 = 困難 (Hard)
 *   3 = 知道 / 良好 (Good)
 *   4 = 簡單 (Easy)
 */
export function scheduleReview(prevProgress, rating, now = Date.now()) {
  const prev = { ...defaultCardProgress(), ...(prevProgress || {}) };
  let { reps, interval, ease, lapses, knownCount, unknownCount } = prev;

  if (rating <= 1) {
    // Again / Don't know
    reps = 0;
    interval = 0;
    ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
    lapses += 1;
    unknownCount += 1;
    return {
      ...prev,
      reps,
      interval,
      ease,
      lapses,
      knownCount,
      unknownCount,
      due: now + 5 * 60 * 1000, // due again in 5 minutes
      lastReviewed: now,
      lastRating: 1
    };
  }

  knownCount += 1;

  if (rating === 2) {
    // Hard
    ease = Math.max(1.3, +(ease - 0.15).toFixed(2));
    if (reps === 0) {
      interval = 0.5; // 12 hours
      reps = 1;
    } else {
      interval = Math.max(1, Math.round(interval * 1.2 * 10) / 10);
      reps += 1;
    }
  } else if (rating === 3) {
    // Good / Know
    if (reps === 0) {
      interval = 1;
    } else if (reps === 1) {
      interval = 4;
    } else {
      interval = Math.round(interval * ease);
    }
    reps += 1;
  } else {
    // Easy
    ease = Math.min(3.0, +(ease + 0.15).toFixed(2));
    if (reps === 0) {
      interval = 4;
    } else if (reps === 1) {
      interval = 7;
    } else {
      interval = Math.round(interval * ease * 1.3);
    }
    reps += 1;
  }

  return {
    ...prev,
    reps,
    interval,
    ease,
    lapses,
    knownCount,
    unknownCount,
    due: now + Math.round(interval * DAY_MS),
    lastReviewed: now,
    lastRating: rating
  };
}

/**
 * Preview human-readable next review interval for 4-button SM-2 mode.
 */
export function previewIntervalLabel(prevProgress, rating) {
  if (rating === 1) return '本輪重考';
  const next = scheduleReview(prevProgress, rating, 0);
  const days = next.interval;
  if (days < 1) {
    const hrs = Math.max(1, Math.round(days * 24));
    return `${hrs} 小時`;
  }
  if (days < 30) return `${Math.round(days)} 天`;
  const months = Math.round((days / 30) * 10) / 10;
  return `${months} 個月`;
}
