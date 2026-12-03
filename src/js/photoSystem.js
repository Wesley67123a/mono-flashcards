/**
 * Smart Photo System for Flashcards, Bio Diagrams, and MC Questions:
 * 1. Auto-crops excess uniform outer margins/frames around diagrams & screenshots
 *    (and returns normalized cropBox so % pins stay accurately aligned).
 * 2. Removes paper/solid background smoothly to transparency.
 * 3. Automatically adapts diagrams, black pointer labels, and monochrome graphs
 *    when switching between Light Mode and Dark Mode.
 * 4. Stores user-attached card photos & custom MC photos in IndexedDB.
 */

const DB_NAME = 'mono_cards_photos_v1';
const STORE_NAME = 'photos';
const processedCache = new Map();

function openPhotoDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCardPhoto(key, dataUrl) {
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(dataUrl, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCardPhoto(key) {
  try {
    const db = await openPhotoDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || '');
      req.onerror = () => reject(req.error);
    });
  } catch {
    return '';
  }
}

export async function deleteCardPhoto(key) {
  try {
    const db = await openPhotoDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}

export function clearProcessedPhotoCache() {
  processedCache.clear();
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

export async function fileToOptimizedDataUrl(file, maxDim = 1280) {
  const rawUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const img = await loadImageElement(rawUrl);
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/png');
}

function colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Sample perimeter pixels of region [x0, y0, x1, y1] to find dominant background color.
 */
function detectBorderBackground(data, width, x0, y0, x1, y1) {
  const buckets = new Map();
  let totalSamples = 0;

  const sample = (x, y) => {
    const idx = (y * width + x) * 4;
    if (data[idx + 3] < 32) return;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 3},${g >> 3},${b >> 3}`;
    let entry = buckets.get(key);
    if (!entry) {
      entry = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    entry.rSum += r;
    entry.gSum += g;
    entry.bSum += b;
    totalSamples += 1;
  };

  const stepX = Math.max(1, Math.floor((x1 - x0) / 120));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 120));

  for (let x = x0; x <= x1; x += stepX) {
    sample(x, y0);
    sample(x, y1);
  }
  for (let y = y0; y <= y1; y += stepY) {
    sample(x0, y);
    sample(x1, y);
  }

  let best = null;
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) best = entry;
  }

  if (!best || totalSamples === 0) {
    return { r: 255, g: 255, b: 255, confidence: 0 };
  }

  return {
    r: Math.round(best.rSum / best.count),
    g: Math.round(best.gSum / best.count),
    b: Math.round(best.bSum / best.count),
    confidence: best.count / totalSamples
  };
}

/**
 * Strip dark/colored screenshot chrome bars on outer edges (e.g. GoodNotes / iPad status bar)
 * if they enclose an inner paper page.
 */
function stripOuterScreenshotFrame(data, w, h) {
  let x0 = 0;
  let y0 = 0;
  let x1 = w - 1;
  let y1 = h - 1;

  const isLightPaperRow = (y) => {
    let lightCount = 0;
    const samples = 40;
    for (let i = 0; i < samples; i += 1) {
      const x = Math.floor(((i + 0.5) / samples) * w);
      const idx = (y * w + x) * 4;
      if (data[idx] > 230 && data[idx + 1] > 230 && data[idx + 2] > 230) lightCount += 1;
    }
    return lightCount / samples;
  };

  const isLightPaperCol = (x) => {
    let lightCount = 0;
    const samples = 40;
    for (let i = 0; i < samples; i += 1) {
      const y = Math.floor(((i + 0.5) / samples) * h);
      const idx = (y * w + x) * 4;
      if (data[idx] > 230 && data[idx + 1] > 230 && data[idx + 2] > 230) lightCount += 1;
    }
    return lightCount / samples;
  };

  // Check if center has a white page while edges are dark screenshot chrome
  const centerPaper = isLightPaperRow(Math.floor(h * 0.5)) > 0.35;
  if (centerPaper) {
    while (y0 < h * 0.32 && isLightPaperRow(y0) < 0.22) y0 += 2;
    while (y1 > h * 0.68 && isLightPaperRow(y1) < 0.22) y1 -= 2;
    while (x0 < w * 0.35 && isLightPaperCol(x0) < 0.22) x0 += 2;
    while (x1 > w * 0.65 && isLightPaperCol(x1) < 0.22) x1 -= 2;
  }

  return { x0, y0, x1, y1 };
}

/**
 * Process an image source to auto-crop uniform background margins and adapt to Light / Dark theme.
 * Returns { url, cropBox: { x0, y0, wRatio, hRatio } }.
 */
export async function processAdaptivePhoto(
  src,
  { theme = 'dark', autoCrop = true, adaptDark = true } = {}
) {
  const defaultBox = { x0: 0, y0: 0, wRatio: 1, hRatio: 1 };
  if (!src) return { url: '', cropBox: defaultBox };
  if (!autoCrop && !adaptDark) return { url: src, cropBox: defaultBox };

  const cacheKey = `${src.slice(0, 180)}_${src.length}::${theme}::${autoCrop ? 1 : 0}::${adaptDark ? 1 : 0}`;
  if (processedCache.has(cacheKey)) {
    return processedCache.get(cacheKey);
  }

  try {
    const img = await loadImageElement(src);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return { url: src, cropBox: defaultBox };

    const maxWorkDim = 1040;
    const scale = Math.min(1, maxWorkDim / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = w;
    srcCanvas.height = h;
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    srcCtx.drawImage(img, 0, 0, w, h);

    const fullImg = srcCtx.getImageData(0, 0, w, h);
    const fullData = fullImg.data;

    let rx0 = 0;
    let ry0 = 0;
    let rx1 = w - 1;
    let ry1 = h - 1;

    if (autoCrop) {
      const stripped = stripOuterScreenshotFrame(fullData, w, h);
      rx0 = stripped.x0;
      ry0 = stripped.y0;
      rx1 = stripped.x1;
      ry1 = stripped.y1;
    }

    const bg = detectBorderBackground(fullData, w, rx0, ry0, rx1, ry1);
    const hasUniformBg = bg.confidence >= 0.28;

    let minX = rx0;
    let minY = ry0;
    let maxX = rx1;
    let maxY = ry1;

    if (autoCrop && hasUniformBg) {
      let foundMinX = rx1;
      let foundMinY = ry1;
      let foundMaxX = rx0;
      let foundMaxY = ry0;
      let fgCount = 0;
      const distThresh = 28;

      for (let y = ry0 + 1; y < ry1; y += 1) {
        for (let x = rx0 + 1; x < rx1; x += 1) {
          const i = (y * w + x) * 4;
          if (fullData[i + 3] < 32) continue;
          const d = colorDist(fullData[i], fullData[i + 1], fullData[i + 2], bg.r, bg.g, bg.b);
          if (d > distThresh) {
            // Confirm at least one neighbor also differs to ignore JPEG dust
            const iRight = i + 4;
            const iDown = i + w * 4;
            const dR = colorDist(fullData[iRight], fullData[iRight + 1], fullData[iRight + 2], bg.r, bg.g, bg.b);
            const dD = colorDist(fullData[iDown], fullData[iDown + 1], fullData[iDown + 2], bg.r, bg.g, bg.b);
            if (dR > 22 || dD > 22) {
              if (x < foundMinX) foundMinX = x;
              if (x > foundMaxX) foundMaxX = x;
              if (y < foundMinY) foundMinY = y;
              if (y > foundMaxY) foundMaxY = y;
              fgCount += 1;
            }
          }
        }
      }

      if (fgCount > 40 && foundMaxX > foundMinX + 12 && foundMaxY > foundMinY + 12) {
        const padX = Math.round((foundMaxX - foundMinX) * 0.035) + 4;
        const padY = Math.round((foundMaxY - foundMinY) * 0.035) + 4;
        minX = Math.max(rx0, foundMinX - padX);
        minY = Math.max(ry0, foundMinY - padY);
        maxX = Math.min(rx1, foundMaxX + padX);
        maxY = Math.min(ry1, foundMaxY + padY);
      }
    }

    const cw = Math.max(1, maxX - minX + 1);
    const ch = Math.max(1, maxY - minY + 1);
    const cropBox = {
      x0: minX / w,
      y0: minY / h,
      wRatio: cw / w,
      hRatio: ch / h
    };

    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw;
    outCanvas.height = ch;
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    outCtx.drawImage(srcCanvas, minX, minY, cw, ch, 0, 0, cw, ch);

    const outImg = outCtx.getImageData(0, 0, cw, ch);
    const d = outImg.data;
    const totalPx = cw * ch;

    const cropBg = detectBorderBackground(d, cw, 0, 0, cw - 1, ch - 1);
    const bgLum = 0.299 * cropBg.r + 0.587 * cropBg.g + 0.114 * cropBg.b;
    const isLightPaperBg = cropBg.confidence >= 0.22 && bgLum > 185;

    // Flood-fill exterior paper background from all 4 borders
    const extMask = new Uint8Array(totalPx);
    if (isLightPaperBg) {
      const queue = new Int32Array(totalPx);
      let qHead = 0;
      let qTail = 0;
      const floodTol = 46;

      const tryPush = (px, py) => {
        const pos = py * cw + px;
        if (extMask[pos]) return;
        const idx = pos * 4;
        if (
          d[idx + 3] < 24 ||
          colorDist(d[idx], d[idx + 1], d[idx + 2], cropBg.r, cropBg.g, cropBg.b) <= floodTol
        ) {
          extMask[pos] = 1;
          queue[qTail++] = pos;
        }
      };

      for (let x = 0; x < cw; x += 1) {
        tryPush(x, 0);
        tryPush(x, ch - 1);
      }
      for (let y = 0; y < ch; y += 1) {
        tryPush(0, y);
        tryPush(cw - 1, y);
      }

      while (qHead < qTail) {
        const pos = queue[qHead++];
        const x = pos % cw;
        const y = (pos - x) / cw;
        if (x > 0) tryPush(x - 1, y);
        if (x + 1 < cw) tryPush(x + 1, y);
        if (y > 0) tryPush(x, y - 1);
        if (y + 1 < ch) tryPush(x, y + 1);
      }
    }

    // Count colorful foreground pixels to distinguish monochrome graphs/schematics from colored illustrations
    let fgTotal = 0;
    let coloredFg = 0;
    for (let pos = 0; pos < totalPx; pos += 1) {
      if (extMask[pos]) continue;
      const idx = pos * 4;
      if (d[idx + 3] < 40) continue;
      const r = d[idx];
      const g = d[idx + 1];
      const b = d[idx + 2];
      const distBg = isLightPaperBg ? colorDist(r, g, b, cropBg.r, cropBg.g, cropBg.b) : 255;
      if (distBg < 24) continue;
      fgTotal += 1;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma > 32) coloredFg += 1;
    }

    const isMonochromeLineArt = fgTotal > 0 && coloredFg / fgTotal < 0.085;

    const buildIntegral = () => {
      const integ = new Int32Array((cw + 1) * (ch + 1));
      const stride = cw + 1;
      for (let y = 1; y <= ch; y += 1) {
        let rowSum = 0;
        for (let x = 1; x <= cw; x += 1) {
          rowSum += extMask[(y - 1) * cw + (x - 1)];
          integ[y * stride + x] = integ[(y - 1) * stride + x] + rowSum;
        }
      }
      return integ;
    };

    let integral = isLightPaperBg ? buildIntegral() : null;

    const hasNearbyExterior = (x, y, rad) => {
      if (!integral) return false;
      const stride = cw + 1;
      const xA = Math.max(0, x - rad);
      const yA = Math.max(0, y - rad);
      const xB = Math.min(cw, x + rad + 1);
      const yB = Math.min(ch, y + rad + 1);
      const sum =
        integral[yB * stride + xB] -
        integral[yA * stride + xB] -
        integral[yB * stride + xA] +
        integral[yA * stride + xA];
      return sum > 0;
    };

    // Absorb enclosed paper counters inside exterior letters (e.g. o, e, p, d, a, b, 0, 8) into extMask
    if (isLightPaperBg && !isMonochromeLineArt) {
      const visited = new Uint8Array(totalPx);
      const bfsQueue = new Int32Array(totalPx);
      const maxCounterArea = 420;
      let addedCounters = false;

      const canVisitCounter = (np) => {
        if (extMask[np] || visited[np]) return false;
        const nIdx = np * 4;
        if (d[nIdx + 3] < 24) return false;
        const nr = d[nIdx];
        const ng = d[nIdx + 1];
        const nb = d[nIdx + 2];
        return (
          Math.max(nr, ng, nb) - Math.min(nr, ng, nb) <= 26 &&
          colorDist(nr, ng, nb, cropBg.r, cropBg.g, cropBg.b) <= 95
        );
      };

      for (let start = 0; start < totalPx; start += 1) {
        if (!canVisitCounter(start)) continue;
        let head = 0;
        let tail = 0;
        let nearExt = false;
        visited[start] = 1;
        bfsQueue[tail++] = start;

        while (head < tail) {
          const cur = bfsQueue[head++];
          const cx = cur % cw;
          const cy = (cur - cx) / cw;
          if (!nearExt && hasNearbyExterior(cx, cy, 6)) {
            nearExt = true;
          }
          if (cx > 0 && canVisitCounter(cur - 1)) {
            visited[cur - 1] = 1;
            bfsQueue[tail++] = cur - 1;
          }
          if (cx + 1 < cw && canVisitCounter(cur + 1)) {
            visited[cur + 1] = 1;
            bfsQueue[tail++] = cur + 1;
          }
          if (cy > 0 && canVisitCounter(cur - cw)) {
            visited[cur - cw] = 1;
            bfsQueue[tail++] = cur - cw;
          }
          if (cy + 1 < ch && canVisitCounter(cur + cw)) {
            visited[cur + cw] = 1;
            bfsQueue[tail++] = cur + cw;
          }
        }

        if (nearExt && tail <= maxCounterArea) {
          for (let i = 0; i < tail; i += 1) {
            extMask[bfsQueue[i]] = 1;
          }
          addedCounters = true;
        }
      }

      if (addedCounters) {
        integral = buildIntegral();
      }
    }

    const bgLumNorm = isLightPaperBg
      ? Math.max(0.75, (0.299 * cropBg.r + 0.587 * cropBg.g + 0.114 * cropBg.b) / 255)
      : 0.98;

    for (let pos = 0; pos < totalPx; pos += 1) {
      const idx = pos * 4;
      let r = d[idx];
      let g = d[idx + 1];
      let b = d[idx + 2];
      let a = d[idx + 3];
      if (a === 0) continue;

      const distBg = isLightPaperBg ? colorDist(r, g, b, cropBg.r, cropBg.g, cropBg.b) : 999;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      if (isMonochromeLineArt) {
        if (extMask[pos]) {
          if (distBg <= 20) {
            d[idx + 3] = 0;
            continue;
          }
          const fade = Math.min(1, Math.max(0, (distBg - 20) / 30));
          a = Math.round(a * fade);
          d[idx + 3] = a;
          if (a === 0) continue;
        } else if (isLightPaperBg && distBg < 26 && chroma < 16) {
          const fade = Math.min(1, Math.max(0, (distBg - 10) / 18));
          a = Math.round(a * fade * 0.15);
          d[idx + 3] = a;
          if (a === 0) continue;
        }

        if (theme === 'dark' && adaptDark) {
          const targetLum = lum < 0.35
            ? 0.93 - lum * 0.35
            : Math.max(0.18, (1 - lum) * 0.72);
          const v = Math.round(targetLum * 255);
          d[idx] = v;
          d[idx + 1] = v;
          d[idx + 2] = Math.min(255, v + 3);
        }
        continue;
      }

      // Colored diagrams & photos: unmix exterior paper & render razor-sharp adaptive labels
      const x = pos % cw;
      const y = (pos - x) / cw;
      const isExteriorAchromatic =
        isLightPaperBg && chroma < 34 && (extMask[pos] === 1 || hasNearbyExterior(x, y, 2));

      if (isExteriorAchromatic) {
        if (distBg <= 16) {
          d[idx + 3] = 0;
          continue;
        }
        const inkAlpha = Math.min(1, Math.max(0, (bgLumNorm - lum) / Math.max(0.25, bgLumNorm - 0.08)));
        a = Math.round(a * inkAlpha);
        if (a <= 3) {
          d[idx + 3] = 0;
          continue;
        }
        d[idx + 3] = a;
        if (theme === 'dark' && adaptDark) {
          d[idx] = 240;
          d[idx + 1] = 242;
          d[idx + 2] = 246;
        } else {
          const inv = 1 / Math.max(0.15, inkAlpha);
          d[idx] = Math.round(Math.max(0, Math.min(255, cropBg.r - (cropBg.r - r) * inv)));
          d[idx + 1] = Math.round(Math.max(0, Math.min(255, cropBg.g - (cropBg.g - g) * inv)));
          d[idx + 2] = Math.round(Math.max(0, Math.min(255, cropBg.b - (cropBg.b - b) * inv)));
        }
        continue;
      }

      if (extMask[pos]) {
        if (distBg <= 18) {
          d[idx + 3] = 0;
          continue;
        }
        const fade = Math.min(1, Math.max(0, (distBg - 18) / 28));
        a = Math.round(a * fade);
        if (a === 0) {
          d[idx + 3] = 0;
          continue;
        }
        d[idx + 3] = a;
        const inv = 1 / Math.max(0.25, fade);
        r = Math.max(0, Math.min(255, Math.round(cropBg.r - (cropBg.r - r) * inv)));
        g = Math.max(0, Math.min(255, Math.round(cropBg.g - (cropBg.g - g) * inv)));
        b = Math.max(0, Math.min(255, Math.round(cropBg.b - (cropBg.b - b) * inv)));
        d[idx] = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
      }

      if (theme === 'dark' && adaptDark) {
        if (chroma < 34 && lum < 0.48 && hasNearbyExterior(x, y, 6)) {
          const lift = Math.round((0.94 - lum * 0.35) * 255);
          d[idx] = lift;
          d[idx + 1] = lift;
          d[idx + 2] = Math.min(255, lift + 4);
        } else {
          d[idx] = Math.round(r * 0.95);
          d[idx + 1] = Math.round(g * 0.95);
          d[idx + 2] = Math.round(b * 0.95);
        }
      }
    }

    outCtx.putImageData(outImg, 0, 0);
    const result = {
      url: outCanvas.toDataURL('image/png'),
      cropBox
    };
    processedCache.set(cacheKey, result);
    return result;
  } catch {
    return { url: src, cropBox: defaultBox };
  }
}

/**
 * Remap percentage coordinates (0..100) from uncropped image space into cropped image space.
 */
export function remapPercentCoords(xPct, yPct, cropBox) {
  if (!cropBox || (cropBox.wRatio === 1 && cropBox.hRatio === 1)) {
    return { x: xPct, y: yPct };
  }
  const nx = ((xPct / 100 - cropBox.x0) / cropBox.wRatio) * 100;
  const ny = ((yPct / 100 - cropBox.y0) / cropBox.hRatio) * 100;
  return {
    x: Math.min(97, Math.max(3, Number(nx.toFixed(2)))),
    y: Math.min(97, Math.max(3, Number(ny.toFixed(2))))
  };
}
