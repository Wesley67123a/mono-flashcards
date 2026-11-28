#!/usr/bin/env node
/**
 * Automatically scans decks/ (including subfolders) and writes decks/manifest.json.
 * Uses the exact same parsers (.docx, .md, .csv, .tsv, .txt, .json) as the browser app.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDeckContent, isSupportedDeckFile } from '../src/js/parser.js';
import { parseDocxArrayBuffer } from '../src/js/docx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DECKS_DIR = path.join(ROOT_DIR, 'decks');
const MANIFEST_PATH = path.join(DECKS_DIR, 'manifest.json');

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function sortRelPaths(relPaths) {
  const rank = (p) => (p.toLowerCase().startsWith('decks/examples/') ? 1 : 0);
  return [...relPaths].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

async function main() {
  const allFiles = await walk(DECKS_DIR);
  const relFiles = sortRelPaths(
    allFiles
      .filter((f) => isSupportedDeckFile(f))
      .map((f) => path.relative(ROOT_DIR, f).split(path.sep).join('/'))
  );

  const decks = [];
  for (const relFromRoot of relFiles) {
    const fullPath = path.join(ROOT_DIR, relFromRoot);
    const relFromDecks = path.relative(DECKS_DIR, fullPath).split(path.sep).join('/');
    const parts = relFromDecks.split('/');
    const category = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    const ext = path.extname(fullPath).slice(1).toLowerCase();

    try {
      const stat = await fs.stat(fullPath);
      let parsed;
      if (ext === 'docx') {
        const buf = await fs.readFile(fullPath);
        parsed = await parseDocxArrayBuffer(buf, relFromRoot);
      } else {
        const raw = await fs.readFile(fullPath, 'utf8');
        parsed = parseDeckContent(raw, relFromRoot);
      }

      if (!parsed.cards || parsed.cards.length === 0) {
        console.warn(`[manifest] Skipped empty deck: ${relFromRoot}`);
        continue;
      }

      decks.push({
        path: relFromRoot,
        title: parsed.title,
        description: parsed.description || '',
        category,
        format: ext,
        count: parsed.cards.length,
        sections: Array.isArray(parsed.sections) ? parsed.sections.length : 0,
        updatedAt: stat.mtime.toISOString()
      });
    } catch (err) {
      console.error(`[manifest] Failed to parse ${relFromRoot}:`, err.message);
    }
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    totalDecks: decks.length,
    decks
  };

  await fs.writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[manifest] Indexed ${decks.length} deck(s) -> decks/manifest.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
