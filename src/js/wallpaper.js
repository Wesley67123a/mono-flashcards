/**
 * Calm, minimal dynamic ambient wallpapers rendered on a background <canvas>.
 * Automatically adapts to Light / Dark theme and pauses when hidden or in Stealth mode.
 */

export const WALLPAPER_OPTIONS = [
  { id: 'mist', label: '晨霧流光' },
  { id: 'waves', label: '水墨波紋' },
  { id: 'rain', label: '靜夜細雨' },
  { id: 'dust', label: '浮光微塵' },
  { id: 'none', label: '純淨素色' }
];

let canvas = null;
let ctx = null;
let rafId = null;
let currentMode = 'mist';
let currentTheme = 'dark';
let paused = false;
let width = 0;
let height = 0;
let dpr = 1;
let particles = [];
let startTime = performance.now();

function resizeCanvas() {
  if (!canvas) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = Math.max(1, Math.floor(width * dpr));
  canvas.height = Math.max(1, Math.floor(height * dpr));
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  seedParticles();
}

function seedParticles() {
  particles = [];
  if (currentMode === 'rain') {
    const count = Math.min(75, Math.max(28, Math.floor((width * height) / 22000)));
    for (let i = 0; i < count; i += 1) {
      particles.push({
        x: Math.random() * (width + 200) - 100,
        y: Math.random() * height,
        len: 14 + Math.random() * 22,
        speed: 4.2 + Math.random() * 3.4,
        alpha: 0.04 + Math.random() * 0.08
      });
    }
  } else if (currentMode === 'dust') {
    const count = Math.min(52, Math.max(20, Math.floor((width * height) / 28000)));
    for (let i = 0; i < count; i += 1) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 1.1 + Math.random() * 2.4,
        vx: (Math.random() - 0.5) * 0.22,
        vy: -0.12 - Math.random() * 0.26,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.06 + Math.random() * 0.14
      });
    }
  }
}

function drawMist(t) {
  ctx.clearRect(0, 0, width, height);
  const isDark = currentTheme === 'dark';
  const blobs = isDark
    ? [
        { rx: 0.28, ry: 0.26, spx: 0.00019, spy: 0.00014, rad: 0.52, color: '212, 220, 232', a: 0.055 },
        { rx: 0.74, ry: 0.68, spx: -0.00016, spy: 0.00021, rad: 0.58, color: '232, 222, 206', a: 0.045 },
        { rx: 0.52, ry: 0.45, spx: 0.00012, spy: -0.00017, rad: 0.46, color: '185, 205, 200', a: 0.04 }
      ]
    : [
        { rx: 0.25, ry: 0.24, spx: 0.00019, spy: 0.00014, rad: 0.55, color: '176, 168, 150', a: 0.16 },
        { rx: 0.76, ry: 0.72, spx: -0.00016, spy: 0.00021, rad: 0.6, color: '154, 172, 178', a: 0.14 },
        { rx: 0.55, ry: 0.4, spx: 0.00012, spy: -0.00017, rad: 0.48, color: '192, 180, 164', a: 0.12 }
      ];

  const maxDim = Math.max(width, height);
  for (let i = 0; i < blobs.length; i += 1) {
    const b = blobs[i];
    const cx = width * (b.rx + Math.sin(t * b.spx + i * 1.9) * 0.16);
    const cy = height * (b.ry + Math.cos(t * b.spy + i * 2.3) * 0.15);
    const r = maxDim * b.rad;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(${b.color}, ${b.a})`);
    g.addColorStop(0.55, `rgba(${b.color}, ${b.a * 0.42})`);
    g.addColorStop(1, `rgba(${b.color}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  }
}

function drawWaves(t) {
  ctx.clearRect(0, 0, width, height);
  const isDark = currentTheme === 'dark';
  const strokeBase = isDark ? '235, 235, 240' : '40, 40, 46';
  const lines = 6;
  const stepX = Math.max(14, Math.floor(width / 90));

  for (let i = 0; i < lines; i += 1) {
    const baseY = height * (0.24 + i * 0.11);
    const alpha = isDark ? 0.035 + (i % 3) * 0.015 : 0.045 + (i % 3) * 0.018;
    ctx.beginPath();
    ctx.strokeStyle = `rgba(${strokeBase}, ${alpha})`;
    ctx.lineWidth = 1.1;

    for (let x = 0; x <= width + stepX; x += stepX) {
      const y =
        baseY +
        Math.sin(x * 0.0032 + t * 0.00045 + i * 0.85) * (18 + i * 3) +
        Math.cos(x * 0.0017 - t * 0.00031 + i * 1.4) * 12;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawRain() {
  ctx.clearRect(0, 0, width, height);
  const isDark = currentTheme === 'dark';
  const rgb = isDark ? '220, 228, 238' : '60, 70, 82';
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';

  for (const p of particles) {
    ctx.strokeStyle = `rgba(${rgb}, ${isDark ? p.alpha : p.alpha * 1.35})`;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x - p.len * 0.18, p.y + p.len);
    ctx.stroke();

    p.x -= p.speed * 0.18;
    p.y += p.speed;
    if (p.y > height + 30) {
      p.y = -30;
      p.x = Math.random() * (width + 160) - 40;
    }
  }
}

function drawDust(t) {
  ctx.clearRect(0, 0, width, height);
  const isDark = currentTheme === 'dark';
  const rgb = isDark ? '240, 238, 230' : '75, 72, 65';

  for (const p of particles) {
    const pulse = 0.65 + 0.35 * Math.sin(t * 0.0012 + p.phase);
    const a = (isDark ? p.alpha : p.alpha * 1.2) * pulse;
    ctx.fillStyle = `rgba(${rgb}, ${a})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();

    p.x += p.vx + Math.sin(t * 0.0004 + p.phase) * 0.08;
    p.y += p.vy;
    if (p.y < -10) {
      p.y = height + 10;
      p.x = Math.random() * width;
    }
    if (p.x < -10) p.x = width + 10;
    if (p.x > width + 10) p.x = -10;
  }
}

function tick(now) {
  if (!shouldAnimate()) {
    rafId = null;
    return;
  }
  const elapsed = now - startTime;
  if (currentMode === 'mist') drawMist(elapsed);
  else if (currentMode === 'waves') drawWaves(elapsed);
  else if (currentMode === 'rain') drawRain();
  else if (currentMode === 'dust') drawDust(elapsed);

  rafId = window.requestAnimationFrame(tick);
}

function shouldAnimate() {
  if (!canvas || !ctx) return false;
  if (paused || currentMode === 'none') return false;
  if (document.visibilityState === 'hidden') return false;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return false;
  }
  return true;
}

function syncLoop() {
  if (!canvas || !ctx) return;
  if (currentMode === 'none') {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    ctx.clearRect(0, 0, width, height);
    canvas.classList.add('hidden');
    return;
  }

  canvas.classList.remove('hidden');

  if (!shouldAnimate()) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    // Render a single calm static frame if reduced-motion is enabled
    if (currentMode === 'mist') drawMist(1000);
    else if (currentMode === 'waves') drawWaves(1000);
    return;
  }

  if (!rafId) {
    rafId = window.requestAnimationFrame(tick);
  }
}

export function initWallpaper(canvasEl, { mode = 'mist', theme = 'dark' } = {}) {
  canvas = canvasEl;
  if (!canvas) return;
  ctx = canvas.getContext('2d');
  currentMode = mode || 'mist';
  currentTheme = theme || 'dark';
  resizeCanvas();

  window.addEventListener('resize', () => {
    resizeCanvas();
    syncLoop();
  });

  document.addEventListener('visibilitychange', () => {
    syncLoop();
  });

  syncLoop();
}

export function updateWallpaper({ mode, theme, isPaused } = {}) {
  let modeChanged = false;
  if (typeof mode === 'string' && mode !== currentMode) {
    currentMode = mode;
    modeChanged = true;
  }
  if (typeof theme === 'string') {
    currentTheme = theme;
  }
  if (typeof isPaused === 'boolean') {
    paused = isPaused;
  }
  if (modeChanged) {
    seedParticles();
  }
  syncLoop();
}
