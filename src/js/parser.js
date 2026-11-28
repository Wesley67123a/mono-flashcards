/**
 * Universal flashcard parser and exporter.
 * Supports Markdown (.md), CSV (.csv), TSV (.tsv), Plain Text (.txt), and JSON (.json).
 * Shared by both the browser app and the Node.js manifest build script.
 */

const FRONT_KEYS = new Set([
  'front', 'question', 'q', 'term', 'word', 'prompt',
  '問題', '題目', '正面', '單字', '字詞', '詞彙'
]);

const BACK_KEYS = new Set([
  'back', 'answer', 'a', 'definition', 'def', 'meaning', 'response',
  '答案', '解答', '背面', '解釋', '意思', '定義'
]);

const HINT_KEYS = new Set(['hint', 'tip', 'clue', '提示', '備註', 'note']);
const TAG_KEYS = new Set(['tags', 'tag', 'category', 'label', '標籤', '分類']);

/**
 * Strip UTF-8 BOM and normalize line endings.
 */
function normalizeText(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

/**
 * Derive a clean human-readable deck title from a file path.
 */
export function titleFromFilename(filename) {
  const base = String(filename || 'Untitled')
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '')
    .replace(/^\d+[-_\s]+/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!base) return '未命名卡組';
  return base.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Normalize tags into a clean array of non-empty strings.
 */
function normalizeTags(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[,，;；]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Create a clean normalized card object.
 */
function makeCard(front, back, hint = '', tags = []) {
  const cleanFront = String(front ?? '').trim();
  const cleanBack = String(back ?? '').trim();
  if (!cleanFront && !cleanBack) return null;
  return {
    front: cleanFront || '（空白題目）',
    back: cleanBack || '（空白答案）',
    hint: String(hint ?? '').trim(),
    tags: normalizeTags(tags)
  };
}

/**
 * RFC-4180 compliant delimited text parser (handles quotes, escaped quotes, multiline cells).
 */
export function parseDelimited(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === delimiter) {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }

    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
      continue;
    }

    cell += ch;
    i += 1;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function detectDelimiter(text, ext) {
  if (ext === 'tsv') return '\t';
  const sample = text.split('\n').slice(0, 8).filter((l) => l.trim());
  if (!sample.length) return ',';
  const counts = {
    '\t': 0,
    ',': 0,
    ';': 0
  };
  for (const line of sample) {
    counts['\t'] += (line.match(/\t/g) || []).length;
    counts[','] += (line.match(/,/g) || []).length;
    counts[';'] += (line.match(/;/g) || []).length;
  }
  if (counts['\t'] >= sample.length && counts['\t'] >= counts[',']) return '\t';
  if (counts[','] > 0) return ',';
  if (counts[';'] >= sample.length) return ';';
  return ',';
}

function parseCsvOrTsv(text, ext, filename) {
  const delimiter = detectDelimiter(text, ext);
  const rows = parseDelimited(text, delimiter);
  if (!rows.length) {
    return { title: titleFromFilename(filename), description: '', cards: [] };
  }

  let frontIdx = 0;
  let backIdx = 1;
  let hintIdx = 2;
  let tagsIdx = 3;
  let startRow = 0;

  const firstLower = rows[0].map((c) => c.trim().toLowerCase());
  const detectedFront = firstLower.findIndex((h) => FRONT_KEYS.has(h));
  const detectedBack = firstLower.findIndex((h) => BACK_KEYS.has(h));

  if (detectedFront !== -1 && detectedBack !== -1) {
    frontIdx = detectedFront;
    backIdx = detectedBack;
    hintIdx = firstLower.findIndex((h) => HINT_KEYS.has(h));
    tagsIdx = firstLower.findIndex((h) => TAG_KEYS.has(h));
    startRow = 1;
  }

  const cards = [];
  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    const front = r[frontIdx] ?? '';
    const back = r[backIdx] ?? '';
    const hint = hintIdx >= 0 ? (r[hintIdx] ?? '') : '';
    const tags = tagsIdx >= 0 ? (r[tagsIdx] ?? '') : '';
    const card = makeCard(front, back, hint, tags);
    if (card) cards.push(card);
  }

  return {
    title: titleFromFilename(filename),
    description: '',
    cards
  };
}

function parseJsonDeck(text, filename) {
  const parsed = JSON.parse(text);
  let title = titleFromFilename(filename);
  let description = '';
  let rawCards = [];

  if (Array.isArray(parsed)) {
    rawCards = parsed;
  } else if (parsed && typeof parsed === 'object') {
    if (typeof parsed.title === 'string' && parsed.title.trim()) {
      title = parsed.title.trim();
    } else if (typeof parsed.name === 'string' && parsed.name.trim()) {
      title = parsed.name.trim();
    }
    if (typeof parsed.description === 'string') {
      description = parsed.description.trim();
    }
    rawCards = Array.isArray(parsed.cards)
      ? parsed.cards
      : Array.isArray(parsed.items)
        ? parsed.items
        : [];
  }

  const cards = [];
  for (const item of rawCards) {
    if (!item || typeof item !== 'object') continue;
    const entries = Object.entries(item);
    let front = '';
    let back = '';
    let hint = '';
    let tags = [];

    for (const [k, v] of entries) {
      const key = k.trim().toLowerCase();
      if (FRONT_KEYS.has(key) && !front) front = v;
      else if (BACK_KEYS.has(key) && !back) back = v;
      else if (HINT_KEYS.has(key) && !hint) hint = v;
      else if (TAG_KEYS.has(key) && tags.length === 0) tags = normalizeTags(v);
    }

    const card = makeCard(front, back, hint, tags);
    if (card) cards.push(card);
  }

  return { title, description, cards };
}

/**
 * Parse YAML-like frontmatter at top of Markdown files.
 */
function extractFrontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*[:：]\s*(.+?)\s*$/);
    if (kv) {
      meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: text.slice(match[0].length) };
}

/**
 * Parse Q: / A: / H: / T: style blocks.
 */
function parseQABlocks(body) {
  const lines = body.split('\n');
  const cards = [];
  let current = null;
  let field = null;

  const qRe = /^(?:[-*]\s*)?(?:Q|Question|Front|問|問題|題目|正面)\s*[:：]\s*(.*)$/i;
  const aRe = /^(?:[-*]\s*)?(?:A|Answer|Back|答|答案|解答|背面)\s*[:：]\s*(.*)$/i;
  const hRe = /^(?:[-*]\s*)?(?:H|Hint|Tip|提示|備註)\s*[:：]\s*(.*)$/i;
  const tRe = /^(?:[-*]\s*)?(?:T|Tags?|Category|標籤|分類)\s*[:：]\s*(.*)$/i;

  const flush = () => {
    if (!current) return;
    const card = makeCard(current.front, current.back, current.hint, current.tags);
    if (card) cards.push(card);
    current = null;
    field = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^---+$/.test(trimmed)) {
      flush();
      continue;
    }

    const qm = rawLine.match(qRe);
    if (qm) {
      flush();
      current = { front: qm[1], back: '', hint: '', tags: '' };
      field = 'front';
      continue;
    }

    if (!current) continue;

    const am = rawLine.match(aRe);
    if (am) {
      current.back = am[1];
      field = 'back';
      continue;
    }

    const hm = rawLine.match(hRe);
    if (hm) {
      current.hint = hm[1];
      field = 'hint';
      continue;
    }

    const tm = rawLine.match(tRe);
    if (tm) {
      current.tags = tm[1];
      field = 'tags';
      continue;
    }

    if (field && (trimmed.length > 0 || current[field].length > 0)) {
      if (field === 'front' || field === 'back' || field === 'hint') {
        current[field] = current[field] ? `${current[field]}\n${rawLine}` : rawLine;
      }
    }
  }

  flush();
  return cards;
}

/**
 * Parse Markdown table: | Front | Back | Hint | Tags |
 */
function parseMarkdownTable(body) {
  const lines = body.split('\n').map((l) => l.trim());
  const tableLines = lines.filter((l) => l.startsWith('|') && l.endsWith('|'));
  if (tableLines.length < 3) return [];

  const splitRow = (line) =>
    line
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim().replace(/<br\s*\/?>/gi, '\n'));

  const headers = splitRow(tableLines[0]).map((h) => h.toLowerCase());
  const isSep = splitRow(tableLines[1]).every((c) => /^:?-{2,}:?$/.test(c));
  if (!isSep) return [];

  let frontIdx = headers.findIndex((h) => FRONT_KEYS.has(h));
  let backIdx = headers.findIndex((h) => BACK_KEYS.has(h));
  const hintIdx = headers.findIndex((h) => HINT_KEYS.has(h));
  const tagsIdx = headers.findIndex((h) => TAG_KEYS.has(h));

  if (frontIdx === -1) frontIdx = 0;
  if (backIdx === -1) backIdx = 1;

  const cards = [];
  for (let i = 2; i < tableLines.length; i++) {
    const cells = splitRow(tableLines[i]);
    if (cells.length < 2) continue;
    const card = makeCard(
      cells[frontIdx],
      cells[backIdx],
      hintIdx >= 0 ? cells[hintIdx] : '',
      tagsIdx >= 0 ? cells[tagsIdx] : ''
    );
    if (card) cards.push(card);
  }
  return cards;
}

/**
 * Parse heading-based Markdown cards:
 * ## Question
 * Answer content...
 */
function parseMarkdownHeadings(body) {
  const sections = body.split(/(?=^#{2,3}\s+)/m).filter((s) => /^#{2,3}\s+/.test(s.trim()));
  const cards = [];

  for (const sec of sections) {
    const lines = sec.trim().split('\n');
    const heading = lines[0].replace(/^#{2,3}\s+/, '').trim();
    const restLines = lines.slice(1);

    let hint = '';
    let tags = [];
    const answerLines = [];

    for (const l of restLines) {
      const trimmed = l.trim();
      if (/^---+$/.test(trimmed)) continue;
      const hm = trimmed.match(/^(?:>\s*)?(?:Hint|Tip|提示)\s*[:：]\s*(.+)$/i);
      if (hm && !hint) {
        hint = hm[1].trim();
        continue;
      }
      const tm = trimmed.match(/^(?:>\s*)?(?:Tags?|標籤)\s*[:：]\s*(.+)$/i);
      if (tm && tags.length === 0) {
        tags = normalizeTags(tm[1]);
        continue;
      }
      answerLines.push(l);
    }

    const answer = answerLines.join('\n').trim();
    if (heading && answer) {
      const card = makeCard(heading, answer, hint, tags);
      if (card) cards.push(card);
    }
  }
  return cards;
}

/**
 * Parse "---" delimited blocks with "?" or "===" or ":::" separator between front & back.
 */
function parseBlockSeparator(body) {
  const blocks = body.split(/\n---+\n/).map((b) => b.trim()).filter(Boolean);
  const cards = [];

  for (const block of blocks) {
    const dividerMatch = block.match(/\n(?:\?|===|:::)\n/);
    if (dividerMatch) {
      const idx = dividerMatch.index;
      const front = block.slice(0, idx).trim();
      const back = block.slice(idx + dividerMatch[0].length).trim();
      const card = makeCard(front, back);
      if (card) cards.push(card);
    }
  }
  return cards;
}

/**
 * Parse single-line delimited cards: "front :: back" or "front\tback" or "front -> back".
 */
function parseSingleLines(body) {
  const lines = body.split('\n');
  const cards = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const cleaned = line.replace(/^[-*]\s+/, '');

    let parts = null;
    if (cleaned.includes('::')) {
      parts = cleaned.split('::');
    } else if (cleaned.includes('\t')) {
      parts = cleaned.split('\t');
    } else if (cleaned.includes(' -> ')) {
      parts = cleaned.split(' -> ');
    } else if (cleaned.includes(' => ')) {
      parts = cleaned.split(' => ');
    }

    if (parts && parts.length >= 2) {
      const card = makeCard(parts[0], parts[1], parts[2] || '', parts[3] || '');
      if (card) cards.push(card);
    }
  }
  return cards;
}

function parseMarkdownOrText(text, filename) {
  const { meta, body: rawBody } = extractFrontmatter(text);
  let title = meta.title || '';
  let description = meta.description || '';
  let body = rawBody;

  // Extract top-level # H1 title if present
  const h1Match = body.match(/^\s*#\s+(.+)\n?/);
  if (h1Match) {
    if (!title) title = h1Match[1].trim();
    body = body.slice(h1Match[0].length);
  }

  // Extract optional subtitle blockquote right under H1
  if (!description) {
    const descMatch = body.match(/^\s*>\s+(.+)\n?/);
    if (descMatch && !/^(?:Hint|Tip|提示|Tags?|標籤)\s*[:：]/i.test(descMatch[1])) {
      description = descMatch[1].trim();
      body = body.slice(descMatch[0].length);
    }
  }

  if (!title) title = titleFromFilename(filename);

  // Try structured parsers in priority order and pick the best match
  const candidates = [
    parseQABlocks(body),
    parseMarkdownTable(body),
    parseBlockSeparator(body),
    parseMarkdownHeadings(body),
    parseSingleLines(body)
  ];

  candidates.sort((a, b) => b.length - a.length);
  const cards = candidates[0] || [];

  return { title, description, cards };
}

/**
 * Main entry point: parse any supported deck file content.
 */
export function parseDeckContent(rawText, filename = 'deck.md') {
  const text = normalizeText(rawText);
  const ext = (filename.split('.').pop() || '').toLowerCase();

  if (ext === 'json') {
    return parseJsonDeck(text, filename);
  }
  if (ext === 'csv' || ext === 'tsv') {
    return parseCsvOrTsv(text, ext, filename);
  }
  if (ext === 'txt') {
    const mdResult = parseMarkdownOrText(text, filename);
    if (mdResult.cards.length > 0) return mdResult;
    return parseCsvOrTsv(text, 'tsv', filename);
  }
  // Default: Markdown (.md)
  return parseMarkdownOrText(text, filename);
}

/**
 * Export a deck into Markdown (.md), CSV (.csv), or JSON (.json) for GitHub upload.
 */
export function exportDeck(deck, format = 'md') {
  const title = deck.title || 'Flashcards';
  const cards = deck.cards || [];

  if (format === 'json') {
    return JSON.stringify(
      {
        title,
        description: deck.description || '',
        cards: cards.map((c) => {
          const obj = { front: c.front, back: c.back };
          if (c.hint) obj.hint = c.hint;
          if (c.tags && c.tags.length) obj.tags = c.tags;
          return obj;
        })
      },
      null,
      2
    );
  }

  if (format === 'csv') {
    const escapeCell = (val) => {
      const s = String(val ?? '');
      if (/[",\n\r]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const rows = [['front', 'back', 'hint', 'tags']];
    for (const c of cards) {
      rows.push([
        c.front,
        c.back,
        c.hint || '',
        (c.tags || []).join(', ')
      ]);
    }
    return rows.map((r) => r.map(escapeCell).join(',')).join('\n') + '\n';
  }

  // Default: clean Q/A Markdown
  const lines = [`# ${title}`];
  if (deck.description) {
    lines.push(`> ${deck.description}`);
  }
  lines.push('');

  for (const c of cards) {
    lines.push(`Q: ${c.front}`);
    lines.push(`A: ${c.back}`);
    if (c.hint) lines.push(`H: ${c.hint}`);
    if (c.tags && c.tags.length) lines.push(`T: ${c.tags.join(', ')}`);
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export const SUPPORTED_EXTENSIONS = ['docx', 'md', 'csv', 'tsv', 'txt', 'json'];

export function isSupportedDeckFile(path) {
  const name = String(path || '').split('/').pop();
  if (!name || name.startsWith('.')) return false;
  const lower = name.toLowerCase();
  if (lower === 'readme.md' || lower === 'manifest.json') return false;
  const ext = lower.split('.').pop();
  return SUPPORTED_EXTENSIONS.includes(ext);
}
