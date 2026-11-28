/**
 * Zero-dependency isomorphic .docx flashcard parser (works in Browser & Node 22+).
 * Reads ZIP Central Directory -> inflates word/document.xml via DecompressionStream('deflate-raw')
 * -> extracts chapter headings and 2/3/4-column Q&A tables (with paragraph/bullet preservation).
 */

import { titleFromFilename, parseDeckContent } from './parser.js';

const HEADER_FRONT_KEYS = new Set([
  'front', 'question', 'q', 'term', 'word', 'prompt', '題目', '問題', '正面', '單字'
]);
const HEADER_BACK_KEYS = new Set([
  'back', 'answer', 'a', 'definition', 'meaning', '答案', '解答', '背面', '解釋', 'marking scheme'
]);

/**
 * Decode XML entities cleanly.
 */
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

/**
 * Inflate raw DEFLATE bytes using standard Web Streams API (Browser & Node 22+).
 */
async function inflateRaw(compressedBytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(compressedBytes);
  writer.close();

  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Extract a named entry (e.g. "word/document.xml") from a ZIP ArrayBuffer / Uint8Array.
 */
async function extractZipEntryText(buffer, targetPath = 'word/document.xml') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (signature 0x06054b50)
  const minPos = Math.max(0, bytes.byteLength - 65557);
  let eocdPos = -1;
  for (let i = bytes.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('無效的 .docx 檔案（找不到 ZIP 結尾標記）');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const decoder = new TextDecoder('utf-8');
  const targetLower = targetPath.toLowerCase();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.toLowerCase() !== targetLower) continue;

    // Read Local File Header (0x04034b50)
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error('損壞的 .docx 內部標頭');
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      return decoder.decode(compressed);
    }
    if (compressionMethod === 8) {
      const inflated = await inflateRaw(compressed);
      return decoder.decode(inflated);
    }
    throw new Error(`不支援的 ZIP 壓縮方式 (${compressionMethod})`);
  }

  throw new Error(`在 .docx 中找不到 ${targetPath}`);
}

/**
 * Extract readable text from a single <w:p> XML fragment.
 */
function extractParagraphText(pXml) {
  let out = '';
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br(?:\s[^>]*)?\/>|<w:tab(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) {
      out += decodeXmlEntities(m[1]);
    } else if (m[0].startsWith('<w:br')) {
      out += '\n';
    } else if (m[0].startsWith('<w:tab')) {
      out += ' ';
    }
  }
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

/**
 * Extract multiline text from a <w:tc> cell XML fragment.
 */
function extractCellText(tcXml) {
  const paras = [];
  const pRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let m;
  while ((m = pRe.exec(tcXml)) !== null) {
    const text = extractParagraphText(m[1]);
    if (text) paras.push(text);
  }
  return paras.join('\n').trim();
}

/**
 * Extract direct child blocks of <w:body> (top-level <w:p> and <w:tbl>) in order.
 */
function iterateBodyBlocks(documentXml) {
  const bodyMatch = documentXml.match(/<w:body(?:\s[^>]*)?>([\s\S]*)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : documentXml;

  const blocks = [];
  const tagRe = /<(\/?)w:(p|tbl)(?=[\s/>])[^>]*?(\/?)>/g;
  let depthTbl = 0;
  let currentType = null;
  let startIdx = -1;
  let m;

  while ((m = tagRe.exec(bodyXml)) !== null) {
    const isClose = m[1] === '/';
    const name = m[2];
    const isSelfClose = m[3] === '/';

    if (name === 'tbl') {
      if (!isClose && !isSelfClose) {
        if (depthTbl === 0) {
          currentType = 'tbl';
          startIdx = m.index;
        }
        depthTbl += 1;
      } else if (isClose) {
        depthTbl = Math.max(0, depthTbl - 1);
        if (depthTbl === 0 && currentType === 'tbl') {
          blocks.push({ type: 'tbl', xml: bodyXml.slice(startIdx, tagRe.lastIndex) });
          currentType = null;
          startIdx = -1;
        }
      }
    } else if (name === 'p' && depthTbl === 0) {
      if (!isClose && !isSelfClose) {
        currentType = 'p';
        startIdx = m.index;
      } else if (isClose && currentType === 'p') {
        blocks.push({ type: 'p', xml: bodyXml.slice(startIdx, tagRe.lastIndex) });
        currentType = null;
        startIdx = -1;
      }
    }
  }
  return blocks;
}

/**
 * Extract rows and cells from a single <w:tbl> XML fragment (ignoring nested tables cleanly).
 */
function extractTableRows(tblXml) {
  const rows = [];
  const trRe = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g;
  let trMatch;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const cells = [];
    const tcRe = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g;
    let tcMatch;
    while ((tcMatch = tcRe.exec(trMatch[1])) !== null) {
      cells.push(extractCellText(tcMatch[1]));
    }
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

/**
 * Derive a compact display tag from a section/chapter heading (e.g. "Ch. 3 Movement..." -> "Ch. 3").
 */
function compactSectionTag(section) {
  if (!section) return '';
  const chMatch = section.match(/^(Ch\.?\s*\d+|Chapter\s*\d+|第\s*\d+\s*章|Unit\s*\d+|Part\s*\d+)/i);
  if (chMatch) return chMatch[1].replace(/\s+/g, ' ').trim();
  return section.length <= 18 ? section : section.slice(0, 18).trim() + '…';
}

/**
 * Parse a .docx ArrayBuffer / Uint8Array into a Mono Cards deck object.
 */
export async function parseDocxArrayBuffer(buffer, filename = 'deck.docx') {
  const xml = await extractZipEntryText(buffer, 'word/document.xml');
  const blocks = iterateBodyBlocks(xml);

  const cards = [];
  const sections = [];
  const sectionSet = new Set();
  const looseParagraphs = [];

  let docTitle = '';
  let currentSection = '';

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];

    if (block.type === 'p') {
      const text = extractParagraphText(block.xml);
      if (!text) continue;
      looseParagraphs.push(text);

      // Capture a short top-of-document heading before any table as possible title / section
      if (text.length <= 110) {
        const nextBlock = blocks[i + 1];
        if (!docTitle && cards.length === 0 && !/^Ch\.?\s*\d+/i.test(text) && nextBlock?.type !== 'tbl') {
          docTitle = text;
        }
        currentSection = text;
      }
      continue;
    }

    if (block.type === 'tbl') {
      const rows = extractTableRows(block.xml);
      if (!rows.length) continue;

      let startRow = 0;
      if (rows[0].length >= 2) {
        const c0 = rows[0][0].toLowerCase().trim();
        const c1 = rows[0][1].toLowerCase().trim();
        if (HEADER_FRONT_KEYS.has(c0) && HEADER_BACK_KEYS.has(c1)) {
          startRow = 1;
        }
      }

      const sectionName = currentSection || '';
      if (sectionName && !sectionSet.has(sectionName)) {
        sectionSet.add(sectionName);
        sections.push(sectionName);
      }
      const shortTag = compactSectionTag(sectionName);

      for (let r = startRow; r < rows.length; r++) {
        const row = rows[r];
        if (row.length < 2) continue;
        const front = row[0].trim();
        const back = row[1].trim();
        const hint = (row[2] || '').trim();
        const extraTags = (row[3] || '')
          .split(/[,，;；]+/)
          .map((t) => t.trim())
          .filter(Boolean);

        if (!front && !back) continue;
        const tags = [];
        if (shortTag) tags.push(shortTag);
        for (const t of extraTags) {
          if (!tags.includes(t)) tags.push(t);
        }

        cards.push({
          front: front || '（空白題目）',
          back: back || '（空白答案）',
          hint,
          tags,
          section: sectionName
        });
      }
    }
  }

  // Fallback: if the .docx had no tables, try parsing paragraphs as Q/A text
  if (cards.length === 0 && looseParagraphs.length > 0) {
    const fallback = parseDeckContent(looseParagraphs.join('\n'), filename.replace(/\.docx$/i, '.md'));
    return {
      title: docTitle || fallback.title || titleFromFilename(filename),
      description: fallback.description || '',
      sections: [],
      cards: fallback.cards
    };
  }

  const cleanTitle = docTitle || titleFromFilename(filename);
  const description = sections.length > 1
    ? `共 ${sections.length} 個章節 · ${cards.length} 張卡片`
    : '';

  return {
    title: cleanTitle,
    description,
    sections,
    cards
  };
}
