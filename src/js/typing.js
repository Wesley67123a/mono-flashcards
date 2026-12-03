/**
 * Follow-Along Copywork & Recall Typing System for Flashcards.
 * Supports English, Traditional Chinese, and Japanese with full IME composition compatibility
 * and smart punctuation equivalence so keyboard differences never block flow.
 */

const PUNCT_EQUIV = new Map([
  ['，', ','], [',', ','], ['、', ','],
  ['。', '.'], ['.', '.'],
  ['：', ':'], [':', ':'],
  ['；', ';'], [';', ';'],
  ['？', '?'], ['?', '?'],
  ['！', '!'], ['!', '!'],
  ['（', '('], ['(', '('],
  ['）', ')'], [')', ')'],
  ['【', '['], ['[', '['],
  ['】', ']'], [']', ']'],
  ['「', '"'], ['」', '"'], ['『', '"'], ['』', '"'],
  ['“', '"'], ['”', '"'], ['"', '"'],
  ['‘', "'"], ['’', "'"], ["'", "'"],
  ['—', '-'], ['–', '-'], ['-', '-']
]);

/**
 * Strip markdown formatting, exam mark annotations, and ^ note lines
 * so the user types clean, meaningful study text.
 */
export function extractTypableText(raw) {
  if (!raw) return '';
  const lines = String(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('^'))
    .map((line) =>
      line
        .replace(/^\s*[-*•]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*\n]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/[（(]\s*\d+(?:\s*[,，]\s*\d+)*\s*(?:m|marks?|分)\s*[）)]/gi, '')
        .replace(/[\[【（(]\s*max\.?\s*\d+\s*[\]】）)]/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    )
    .filter(Boolean);

  return lines.join('\n');
}

function normalizeChar(ch) {
  if (!ch) return '';
  if (/\s/.test(ch)) return ' ';
  if (PUNCT_EQUIV.has(ch)) return PUNCT_EQUIV.get(ch);
  return ch.toLowerCase();
}

export function isCharMatch(typedChar, targetChar) {
  if (!typedChar || !targetChar) return false;
  if (typedChar === targetChar) return true;
  return normalizeChar(typedChar) === normalizeChar(targetChar);
}

function escapeHtmlChar(ch) {
  if (ch === '&') return '&amp;';
  if (ch === '<') return '&lt;';
  if (ch === '>') return '&gt;';
  if (ch === '"') return '&quot;';
  if (ch === '\n') return '↵\n';
  return ch;
}

/**
 * Compare typed input against target text and build highlighted guide HTML + metrics.
 */
export function evaluateTyping(targetText, typedText, { blind = false } = {}) {
  const targetChars = Array.from(targetText || '');
  const typedChars = Array.from(typedText || '');
  const total = targetChars.length;

  if (total === 0) {
    return {
      html: '',
      total: 0,
      typedLen: 0,
      correct: 0,
      accuracy: 100,
      completed: false
    };
  }

  let correct = 0;
  const parts = [];

  for (let i = 0; i < total; i += 1) {
    const tChar = targetChars[i];
    const isPunctOrSpace = /[\s,.;:?!()[\]"'\-，。、：；？！（）【】「」『』—–]/.test(tChar);

    if (i < typedChars.length) {
      const uChar = typedChars[i];
      if (isCharMatch(uChar, tChar)) {
        correct += 1;
        parts.push(`<span class="tc-ok">${escapeHtmlChar(tChar)}</span>`);
      } else {
        parts.push(`<span class="tc-err" title="${escapeHtmlChar(tChar)}">${escapeHtmlChar(tChar)}</span>`);
      }
    } else if (i === typedChars.length) {
      const display = blind && !isPunctOrSpace ? '·' : escapeHtmlChar(tChar);
      parts.push(`<span class="tc-cur">${display}</span>`);
    } else {
      const display = blind && !isPunctOrSpace ? '·' : escapeHtmlChar(tChar);
      parts.push(`<span class="tc-ghost">${display}</span>`);
    }
  }

  const typedLen = Math.min(typedChars.length, total);
  const accuracy = typedLen > 0 ? Math.round((correct / typedLen) * 100) : 100;
  const completed = typedChars.length >= total && correct === total;

  return {
    html: parts.join(''),
    total,
    typedLen,
    correct,
    accuracy,
    completed
  };
}
