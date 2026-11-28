/**
 * GitHub deck auto-discovery, live API sync, and optional direct file upload to decks/.
 * Supports .docx (Q&A tables + chapter headings), .md, .csv, .tsv, .txt, and .json.
 */

import { parseDeckContent, isSupportedDeckFile, titleFromFilename } from './parser.js';
import { parseDocxArrayBuffer } from './docx.js';
import { makeCardId } from './srs.js';

const DEFAULT_REPO_CONFIG = {
  owner: 'Wesley67123a',
  repo: 'mono-flashcards',
  branch: 'main',
  folder: 'decks'
};

/**
 * Detect GitHub owner/repo automatically when hosted on *.github.io/<repo>/,
 * falling back to user settings or the repository defaults.
 */
export function resolveRepoConfig(settings = {}) {
  let detectedOwner = '';
  let detectedRepo = '';

  if (typeof window !== 'undefined' && window.location) {
    const hostMatch = window.location.hostname.match(/^([^.]+)\.github\.io$/i);
    if (hostMatch) {
      detectedOwner = hostMatch[1];
      const seg = window.location.pathname.split('/').filter(Boolean)[0];
      if (seg) detectedRepo = seg;
    }
  }

  return {
    owner: (settings.githubOwner || '').trim() || detectedOwner || DEFAULT_REPO_CONFIG.owner,
    repo: (settings.githubRepo || '').trim() || detectedRepo || DEFAULT_REPO_CONFIG.repo,
    branch: (settings.githubBranch || '').trim() || DEFAULT_REPO_CONFIG.branch,
    folder: (settings.githubFolder || '').trim().replace(/^\/+|\/+$/g, '') || DEFAULT_REPO_CONFIG.folder
  };
}

export function getGitHubUploadUrl(config) {
  return `https://github.com/${config.owner}/${config.repo}/upload/${config.branch}/${config.folder}`;
}

export function getGitHubFolderUrl(config) {
  return `https://github.com/${config.owner}/${config.repo}/tree/${config.branch}/${config.folder}`;
}

function isDocxPath(path) {
  return /\.docx$/i.test(String(path || ''));
}

/**
 * Prioritize user's top-level decks above decks/examples/ sample decks.
 */
export function sortDeckPaths(paths) {
  const rank = (p) => {
    const lower = String(p || '').toLowerCase();
    if (lower.includes('/examples/') || lower.startsWith('examples/')) return 1;
    return 0;
  };
  return [...paths].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return String(a).localeCompare(String(b));
  });
}

/**
 * Attach stable IDs and chapter sections to parsed cards.
 */
export function hydrateDeck({ id, path, title, description, category, format, source, cards, sections, updatedAt }) {
  const seen = new Map();
  const sectionList = Array.isArray(sections) ? [...sections] : [];
  const sectionSet = new Set(sectionList);

  const hydratedCards = (cards || []).map((c, idx) => {
    let cardId = makeCardId(id, c.front, idx);
    if (seen.has(cardId)) {
      const count = seen.get(cardId) + 1;
      seen.set(cardId, count);
      cardId = `${cardId}_${count}`;
    } else {
      seen.set(cardId, 1);
    }
    const section = c.section || '';
    if (section && !sectionSet.has(section)) {
      sectionSet.add(section);
      sectionList.push(section);
    }
    return {
      id: cardId,
      deckId: id,
      deckTitle: title,
      front: c.front,
      back: c.back,
      hint: c.hint || '',
      tags: Array.isArray(c.tags) ? c.tags : [],
      section
    };
  });

  return {
    id,
    path: path || '',
    title: title || titleFromFilename(path || id),
    description: description || '',
    category: category || '',
    format: (format || 'md').toUpperCase(),
    source: source || 'github',
    updatedAt: updatedAt || '',
    sections: sectionList,
    cards: hydratedCards
  };
}

/**
 * Load all decks indexed in local/deployed decks/manifest.json (fast, zero API rate limit).
 */
export async function loadDecksFromManifest(folder = 'decks') {
  const manifestUrl = `./${folder}/manifest.json?t=${Date.now()}`;
  const res = await fetch(manifestUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`找不到 ${folder}/manifest.json (${res.status})`);
  }
  const manifest = await res.json();
  const entries = Array.isArray(manifest.decks) ? manifest.decks : [];

  const decks = await Promise.all(
    entries.map(async (entry) => {
      const encodedPath = entry.path.split('/').map(encodeURIComponent).join('/');
      const fileUrl = `./${encodedPath}?t=${Date.now()}`;
      const fileRes = await fetch(fileUrl, { cache: 'no-store' });
      if (!fileRes.ok) return null;

      let parsed;
      if (isDocxPath(entry.path)) {
        const buf = await fileRes.arrayBuffer();
        parsed = await parseDocxArrayBuffer(buf, entry.path);
      } else {
        const rawText = await fileRes.text();
        parsed = parseDeckContent(rawText, entry.path);
      }

      return hydrateDeck({
        id: `gh:${entry.path}`,
        path: entry.path,
        title: parsed.title || entry.title,
        description: parsed.description || entry.description || '',
        category: entry.category || '',
        format: entry.format || entry.path.split('.').pop(),
        source: 'github',
        updatedAt: entry.updatedAt || manifest.generatedAt || '',
        sections: parsed.sections || [],
        cards: parsed.cards
      });
    })
  );

  return decks.filter((d) => d && d.cards.length > 0);
}

/**
 * Live fetch directly from GitHub Git Trees API + raw.githubusercontent.com.
 * Picks up newly uploaded .docx/.md/.csv/.json files within seconds without waiting for Pages rebuild!
 */
export async function syncDecksFromGitHubApi(config, token = '') {
  const { owner, repo, branch, folder } = config;
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const treeRes = await fetch(treeUrl, { headers, cache: 'no-store' });
  if (!treeRes.ok) {
    if (treeRes.status === 404) {
      throw new Error(`找不到 GitHub 倉庫 ${owner}/${repo}（或分支 ${branch}）`);
    }
    if (treeRes.status === 403) {
      throw new Error('GitHub API 請求達到上限，請稍後再試或於設定填入 Token');
    }
    throw new Error(`GitHub API 錯誤 (${treeRes.status})`);
  }

  const treeData = await treeRes.json();
  const prefix = `${folder}/`;
  const matchingItems = (treeData.tree || [])
    .filter((item) => item.type === 'blob' && item.path.startsWith(prefix))
    .filter((item) => isSupportedDeckFile(item.path));

  const sortedPaths = sortDeckPaths(matchingItems.map((i) => i.path));
  const itemByPath = new Map(matchingItems.map((i) => [i.path, i]));
  const deckFiles = sortedPaths.map((p) => itemByPath.get(p));

  const decks = await Promise.all(
    deckFiles.map(async (item) => {
      const encodedPath = item.path.split('/').map(encodeURIComponent).join('/');
      let fileRes;
      if (token) {
        fileRes = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`,
          { headers: { ...headers, Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' }
        );
      } else {
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}?t=${Date.now()}`;
        fileRes = await fetch(rawUrl, { cache: 'no-store' });
      }
      if (!fileRes.ok) return null;

      let parsed;
      if (isDocxPath(item.path)) {
        const buf = await fileRes.arrayBuffer();
        parsed = await parseDocxArrayBuffer(buf, item.path);
      } else {
        const rawText = await fileRes.text();
        parsed = parseDeckContent(rawText, item.path);
      }

      const rel = item.path.slice(prefix.length);
      const parts = rel.split('/');
      const category = parts.length > 1 ? parts.slice(0, -1).join('/') : '';

      return hydrateDeck({
        id: `gh:${item.path}`,
        path: item.path,
        title: parsed.title,
        description: parsed.description,
        category,
        format: item.path.split('.').pop(),
        source: 'github',
        updatedAt: new Date().toISOString(),
        sections: parsed.sections || [],
        cards: parsed.cards
      });
    })
  );

  return decks.filter((d) => d && d.cards.length > 0);
}

/**
 * Base64 encode UTF-8 text safely in the browser.
 */
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Commit/upload a deck file directly into GitHub decks/ using the user's PAT.
 */
export async function uploadDeckToGitHub({ config, token, filename, content, message }) {
  if (!token) {
    throw new Error('請先設定 GitHub Personal Access Token（僅存於本機瀏覽器）');
  }
  const { owner, repo, branch, folder } = config;
  const safeName = filename
    .trim()
    .replace(/^\/+/, '')
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff/]/g, '-');
  const fullPath = `${folder}/${safeName}`;
  const encodedPath = fullPath.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };

  // Check if file exists so we include sha for updates
  let existingSha = null;
  const checkRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers });
  if (checkRes.ok) {
    const existing = await checkRes.json();
    existingSha = existing.sha;
  }

  const body = {
    message: message || `Add/update flashcard deck: ${safeName}`,
    content: utf8ToBase64(content),
    branch
  };
  if (existingSha) body.sha = existingSha;

  const putRes = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body)
  });

  if (!putRes.ok) {
    const errData = await putRes.json().catch(() => ({}));
    throw new Error(errData.message || `上傳失敗 (${putRes.status})`);
  }

  return await putRes.json();
}
