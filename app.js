'use strict';

// ── Constants ───────────────────────────────────────────────────────────────

const BASE_BITRATES = {
  '426x240':   0.4,
  '640x360':   1.0,
  '854x480':   2.5,
  '1280x720':  5.0,
  '1920x1080': 8.0,
  '2560x1440': 16.0,
  '3840x2160': 35.0,
  '7680x4320': 80.0,
};

// Hardware codec map: base CPU codec → hardware-accelerated equivalents
const HW_CODEC_MAP = {
  'libx264':    { nvgpu: 'h264_nvenc',  amdgpu: 'h264_amf',   intelgpu: 'h264_qsv'   },
  'libx265':    { nvgpu: 'hevc_nvenc',  amdgpu: 'hevc_amf',   intelgpu: 'hevc_qsv'   },
  'libvvenc':   { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'libvpx':     { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'libvpx-vp9': { nvgpu: null,          amdgpu: null,          intelgpu: 'vp9_qsv'    },
  'libsvtav1':  { nvgpu: 'av1_nvenc',   amdgpu: 'av1_amf',    intelgpu: 'av1_qsv'    },
  'mpeg2video': { nvgpu: null,          amdgpu: null,          intelgpu: 'mpeg2_qsv'  },
  'mpeg4':      { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'libtheora':  { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'prores_ks':  { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'dnxhd':      { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'r10k':       { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'braw':       { nvgpu: null,          amdgpu: null,          intelgpu: null          },
  'rawvideo':   { nvgpu: null,          amdgpu: null,          intelgpu: null          },
};

const HW_LABELS = { nvgpu: 'NVIDIA GPU', amdgpu: 'AMD GPU', intelgpu: 'Intel GPU' };

const QUALITY_STEPS = [
  [15,  'Very Low', 'var(--color-accent-tertiary)'],
  [30,  'Low',      '#ff8e53'],
  [50,  'Medium',   'var(--color-warning-fg)'],
  [70,  'Good',     '#9be564'],
  [85,  'High',     'var(--color-accent-primary)'],
  [95,  'Ultra',    'var(--color-accent-secondary)'],
  [100, 'Lossless', '#c97fff'],
];

// ── State ───────────────────────────────────────────────────────────────────

let currentCodecName   = 'H.265';
let currentCodecFactor = 0.55;
let currentFfCodec     = 'libx265';
let currentFfProfile   = null;
let currentHw          = 'cpu';
let currentPasses      = 1;
let currentOs          = 'linux';
let rawBitrate = 0, rawMin = 0, rawMax = 0;
let rawGpuRenderer = '';

// ── Formatters ───────────────────────────────────────────────────────────────

function fmtBitrate(mbps) {
  if (mbps < 1) {
    const kb = mbps * 1000;
    return { num: kb.toFixed(0), unit: 'Kbit/s' };
  }
  if (mbps < 1000) {
    return { num: mbps.toFixed(1), unit: 'Mbit/s' };
  }
  return { num: (mbps / 1000).toFixed(2), unit: 'Gbit/s' };
}

function fmtBitrateShort(mbps) {
  const f = fmtBitrate(mbps);
  return `${f.num} ${f.unit}`;
}

// FFmpeg uses kbps integers: e.g. 8000k
function toFfmpegBitrate(mbps) {
  return `${Math.round(mbps * 1000)}k`;
}

function fmtSizeDetailed(bytes) {
  if (bytes <= 0) return { num: '0', unit: 'MB' };
  if (bytes >= 1e12) return { num: (bytes / 1e12).toFixed(2), unit: 'TB' };
  if (bytes >= 1e9) {
    const val = bytes / 1e9;
    return { num: val >= 10 ? val.toFixed(1) : val.toFixed(2), unit: 'GB' };
  }
  if (bytes >= 1e6) {
    const val = bytes / 1e6;
    return { num: val >= 100 ? val.toFixed(0) : (val >= 10 ? val.toFixed(1) : val.toFixed(2)), unit: 'MB' };
  }
  if (bytes >= 1e3) {
    const val = bytes / 1e3;
    return { num: val >= 10 ? val.toFixed(0) : val.toFixed(1), unit: 'KB' };
  }
  return { num: Math.round(bytes).toString(), unit: 'B' };
}

function fmtSize(bytes) {
  const f = fmtSizeDetailed(bytes);
  return `${f.num} ${f.unit}`;
}

// ── Theme Management ─────────────────────────────────────────────────────────

function applyTheme(theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  const toggleBtn = document.getElementById('themeToggle');
  const toggleText = document.getElementById('themeToggleText');
  if (toggleBtn && toggleText) {
    const isLight = theme === 'light';
    toggleBtn.setAttribute('aria-pressed', String(isLight));
    toggleBtn.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
    toggleText.textContent = isLight ? 'Dark' : 'Light';
  }
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem('bitrate-calc-theme');
  } catch {
    saved = null;
  }
  const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  const initial = saved === 'light' || saved === 'dark' ? saved : (prefersLight ? 'light' : 'dark');
  applyTheme(initial);
}

// ── OS Helpers ───────────────────────────────────────────────────────────────

function detectOs() {
  const ua = navigator.userAgent.toLowerCase();
  const pl = (navigator.platform || '').toLowerCase();
  if (pl.includes('win') || ua.includes('windows')) return 'windows';
  if (pl.includes('mac') || ua.includes('macintosh') || ua.includes('mac os')) return 'mac';
  return 'linux';
}

function setOsButton(os) {
  document.querySelectorAll('[data-os]').forEach(b => {
    const active = b.dataset.os === os;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

// Windows null device is NUL; Linux/macOS use /dev/null
function nullDevice() {
  return currentOs === 'windows' ? 'NUL' : '/dev/null';
}

// ── GPU Detection ────────────────────────────────────────────────────────────

function detectGpu() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return 'cpu';

    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL).toLowerCase()
      : gl.getParameter(gl.RENDERER).toLowerCase();
    rawGpuRenderer = renderer;

    if (renderer.includes('nvidia') || renderer.includes('geforce') || renderer.includes('quadro') || renderer.includes('nvenc')) return 'nvgpu';
    if (renderer.includes('amd') || renderer.includes('radeon') || renderer.includes('rx ')) return 'amdgpu';
    if (renderer.includes('intel') || renderer.includes('iris') || renderer.includes('uhd') || renderer.includes('hd graphics')) return 'intelgpu';
  } catch {
    // WebGL unavailable
  }
  return 'cpu';
}

function isAv1HwEncodeSupported(hw, renderer) {
  if (hw === 'cpu') return true;
  const r = renderer;
  const model = r.match(/\b(\d{4})\b/);
  const gen = model ? Math.floor(parseInt(model[1], 10) / 100) : null;

  if (hw === 'nvgpu')    return gen !== null && gen >= 40;
  if (hw === 'amdgpu')   return gen !== null && gen >= 70;
  if (hw === 'intelgpu') return /arc/.test(r);
  return false;
}

function setHwButton(hw) {
  document.querySelectorAll('[data-hw]').forEach(b => {
    const active = b.dataset.hw === hw;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

// ── Codec Resolution ─────────────────────────────────────────────────────────

function resolveCodec(baseCodec, hw) {
  if (hw === 'cpu') return baseCodec;
  const map = HW_CODEC_MAP[baseCodec];
  if (!map) return baseCodec;
  return map[hw] || baseCodec;
}

function isHwSupported(baseCodec, hw) {
  if (hw === 'cpu') return true;
  const map = HW_CODEC_MAP[baseCodec];
  return !!(map && map[hw]);
}

function getActiveResolution() {
  const resSelect = document.getElementById('resolution').value;
  if (resSelect === 'custom') {
    const width  = Math.max(1, parseInt(document.getElementById('customW').value, 10) || 1920);
    const height = Math.max(1, parseInt(document.getElementById('customH').value, 10) || 1080);
    return { resSelect, width, height };
  }
  const [width, height] = resSelect.split('x').map(Number);
  return { resSelect, width, height };
}

function getActiveFps() {
  const fpsRaw = document.getElementById('fps').value;
  if (fpsRaw === 'custom') {
    return Math.max(1, parseInt(document.getElementById('customFps').value, 10) || 60);
  }
  return parseInt(fpsRaw, 10);
}

// ── UI Sync & Event Handlers ─────────────────────────────────────────────────

function syncSliderVars(slider) {
  slider.style.setProperty('--attr-min', slider.min || '1');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
}

function onResChange() {
  const val = document.getElementById('resolution').value;
  document.getElementById('customResWrap').hidden = val !== 'custom';
  calculate();
}

function onFpsChange() {
  const val = document.getElementById('fps').value;
  document.getElementById('customFpsWrap').hidden = val !== 'custom';
  calculate();
}

function selectCodec(btn) {
  document.querySelectorAll('.codec-btn').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  currentCodecFactor = parseFloat(btn.dataset.factor);
  currentCodecName   = btn.dataset.codec;
  currentFfCodec     = btn.dataset.ffcodec;
  currentFfProfile   = btn.dataset.ffprofile || null;
  calculate();
}

function selectHw(btn) {
  currentHw = btn.dataset.hw;
  setHwButton(currentHw);
  calculate();
}

function selectPass(btn) {
  document.querySelectorAll('[data-pass]').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  currentPasses = parseInt(btn.dataset.pass, 10);
  calculate();
}

function selectOs(btn) {
  currentOs = btn.dataset.os;
  setOsButton(currentOs);
  calculate();
}

function setQuality(val, btn) {
  const slider = document.getElementById('quality');
  slider.value = val;
  syncSliderVars(slider);
  document.querySelectorAll('.preset-btn').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  calculate();
}

function onSliderChange() {
  const slider = document.getElementById('quality');
  const q = parseInt(slider.value, 10);
  syncSliderVars(slider);
  document.querySelectorAll('.preset-btn').forEach(b => {
    const active = parseInt(b.dataset.q, 10) === q;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  calculate();
}

// ── Core Calculation ─────────────────────────────────────────────────────────

function calculate() {
  const { resSelect, width, height } = getActiveResolution();
  const fps     = getActiveFps();
  const slider  = document.getElementById('quality');
  const quality = parseInt(slider.value, 10);
  syncSliderVars(slider);

  const key         = `${width}x${height}`;
  const baseBitrate = BASE_BITRATES[key] ?? (8.0 * (width * height) / (1920 * 1080));

  const fpsFactor     = Math.pow(fps / 30, 0.75);
  const qualityFactor = 0.2 + (quality / 100) * 1.8;
  const bitrate       = baseBitrate * fpsFactor * qualityFactor * currentCodecFactor;

  rawBitrate = bitrate;
  rawMin     = bitrate * 0.5;
  rawMax     = bitrate * 1.5;

  const bitsPerSec   = bitrate * 1_000_000;
  const bytesPerSec  = bitsPerSec / 8;
  const bytesPerMin  = bytesPerSec * 60;
  const bytesPerHour = bytesPerMin * 60;
  const pp = (width * height * fps) / 1_000_000;

  // Update result panel
  const mf = fmtBitrate(bitrate);
  document.getElementById('bitrateVal').textContent  = mf.num;
  document.getElementById('bitrateUnit').textContent = mf.unit;
  document.getElementById('bitrateMin').textContent  = fmtBitrateShort(rawMin);
  document.getElementById('bitrateMax').textContent  = fmtBitrateShort(rawMax);
  document.getElementById('sizePerSec').textContent  = fmtSize(bytesPerSec);
  document.getElementById('sizePerMin').textContent  = fmtSize(bytesPerMin);
  document.getElementById('sizePerHour').textContent = fmtSize(bytesPerHour);
  document.getElementById('pixelsPerSec').textContent = pp >= 1000
    ? (pp / 1000).toFixed(1) + 'B'
    : pp.toFixed(1) + 'M';
  document.getElementById('codecName').textContent = currentCodecName;

  // Quality label & aria-valuetext
  const s = QUALITY_STEPS.find(([t]) => quality <= t) || QUALITY_STEPS[QUALITY_STEPS.length - 1];
  const ql = document.getElementById('qualityLabel');
  ql.textContent = `${s[1]} · ${quality}%`;
  ql.style.color = s[2];
  slider.setAttribute('aria-valuetext', `${quality}% — ${s[1]}`);

  // Info text
  const resLabel = resSelect === 'custom'
    ? `${width}×${height}`
    : resSelect.replace('x', '×');
  document.getElementById('infoText').textContent =
    `${resLabel} @ ${fps}fps · ${currentCodecName} · ${s[1]}. ` +
    `VBR range: ${fmtBitrateShort(rawMin)} – ${fmtBitrateShort(rawMax)}.`;

  updateDurationCalculator();
  updateFfmpegBlock(width, height);
  updateHwWarning();
}

// ── FFmpeg Command Builder ────────────────────────────────────────────────────

function buildCommandParts(width, height) {
  const bv   = toFfmpegBitrate(rawBitrate);
  const minV = toFfmpegBitrate(rawMin);
  const maxV = toFfmpegBitrate(rawMax);
  const buf  = toFfmpegBitrate(rawMax * 2); // bufsize = 2× maxrate

  const base    = currentFfCodec;
  const codec   = resolveCodec(base, currentHw);
  const profile = currentFfProfile;
  const hw      = currentHw;
  const passes  = currentPasses;
  const fpsVal  = getActiveFps();

  let pixFmt     = 'yuv420p';
  let outputExt  = 'mp4';
  const extraPairs = [];

  if (base === 'libx264' || codec === 'h264_nvenc' || codec === 'h264_amf' || codec === 'h264_qsv') {
    if      (hw === 'cpu')      extraPairs.push(['-preset', 'slow'],    ['-profile:v', 'high']);
    else if (hw === 'nvgpu')    extraPairs.push(['-preset', 'p6'],      ['-profile:v', 'high']);
    else if (hw === 'amdgpu')   extraPairs.push(['-quality', 'quality']);
    else if (hw === 'intelgpu') extraPairs.push(['-preset', 'veryslow']);
  } else if (base === 'libx265' || codec === 'hevc_nvenc' || codec === 'hevc_amf' || codec === 'hevc_qsv') {
    if      (hw === 'cpu')      extraPairs.push(['-preset', 'medium'],  ['-tag:v', 'hvc1']);
    else if (hw === 'nvgpu')    extraPairs.push(['-preset', 'p5'],      ['-tag:v', 'hvc1']);
    else if (hw === 'amdgpu')   extraPairs.push(['-quality', 'quality'],['-tag:v', 'hvc1']);
    else if (hw === 'intelgpu') extraPairs.push(['-preset', 'medium'],  ['-tag:v', 'hvc1']);
  } else if (base === 'libvvenc') {
    extraPairs.push(['-preset', 'medium']);
  } else if (base === 'libvpx') {
    extraPairs.push(['-quality', 'good'], ['-cpu-used', '2']);
    outputExt = 'webm';
  } else if (base === 'libvpx-vp9' || codec === 'vp9_qsv') {
    if (hw === 'cpu') extraPairs.push(['-quality', 'good'], ['-cpu-used', '2'], ['-row-mt', '1']);
    else              extraPairs.push(['-preset', 'medium']);
    outputExt = 'webm';
  } else if (base === 'libsvtav1' || codec === 'av1_nvenc' || codec === 'av1_amf' || codec === 'av1_qsv') {
    if      (hw === 'cpu')      extraPairs.push(['-cpu-used', '4'], ['-row-mt', '1']);
    else if (hw === 'nvgpu')    extraPairs.push(['-preset', 'p4']);
    else if (hw === 'amdgpu')   extraPairs.push(['-quality', 'quality']);
    else if (hw === 'intelgpu') extraPairs.push(['-preset', 'medium']);
    outputExt = 'mkv';
  } else if (base === 'prores_ks') {
    const profileMap = { lt: '1', standard: '2', hq: '3', '4444': '4', '4444xq': '5' };
    extraPairs.push(['-profile:v', profileMap[profile] || '3']);
    pixFmt = (profile === '4444' || profile === '4444xq') ? 'yuva444p10le' : 'yuv422p10le';
    outputExt = 'mov';
  } else if (base === 'dnxhd') {
    pixFmt = 'yuv422p';
    outputExt = 'mxf';
  } else if (base === 'mpeg2video' || codec === 'mpeg2_qsv') {
    extraPairs.push(['-g', '15'], ['-bf', '2']);
    outputExt = 'mpg';
  } else if (base === 'rawvideo') {
    pixFmt = 'rgb48le';
    outputExt = 'avi';
  } else if (base === 'libtheora') {
    outputExt = 'ogv';
  }

  const audioKbps = getAudioKbps();
  const noVbr = base === 'libsvtav1' && hw === 'cpu';
  return { codec, pixFmt, outputExt, extraPairs, bv, minV, maxV, buf, fpsVal, hw, passes, noVbr, audioKbps };
}

function updateFfmpegBlock(width, height) {
  const d = buildCommandParts(width, height);
  const { codec, pixFmt, outputExt, extraPairs, bv, minV, maxV, buf, fpsVal, hw, passes, noVbr, audioKbps } = d;

  const T    = (cls, text) => `<span class="${cls}">${text}</span>`;
  const flag = t => T('tok-flag', t);
  const val  = t => T('tok-val', t);

  const buildPassLines = (passNum) => {
    const lines = [];

    let initPart = '';
    if      (hw === 'nvgpu')    initPart = `${flag('-hwaccel')} ${val('cuda')} `;
    else if (hw === 'amdgpu')   initPart = `${flag('-hwaccel')} ${val('d3d11va')} `;
    else if (hw === 'intelgpu') initPart = `${flag('-hwaccel')} ${val('qsv')} `;

    lines.push(`${T('tok-cmd', 'ffmpeg')} ${initPart}${flag('-i')} ${val('input.mp4')}`);
    lines.push(`  ${flag('-vcodec')} ${val(codec)}`);
    extraPairs.forEach(([f, v]) => lines.push(`  ${flag(f)} ${val(v)}`));
    lines.push(`  ${flag('-vf')} ${val(`scale=${width}:${height}`)}`);
    lines.push(`  ${flag('-r')} ${val(fpsVal)}`);
    lines.push(`  ${flag('-pix_fmt')} ${val(pixFmt)}`);

    if (passes === 2) {
      lines.push(`  ${flag('-pass')} ${val(String(passNum))}`);
      if (passNum === 1) lines.push(`  ${flag('-an')}`);
    }

    lines.push(`  ${flag('-b:v')} ${val(bv)}`);
    lines.push(`  ${flag('-minrate')} ${val(minV)}`);
    if (!noVbr) lines.push(`  ${flag('-maxrate')} ${val(maxV)}`);
    lines.push(`  ${flag('-bufsize')} ${val(buf)}`);

    if (passes === 1 || passNum === 2) {
      if (audioKbps > 0) {
        lines.push(`  ${flag('-acodec')} ${val('aac')} ${flag('-b:a')} ${val(audioKbps + 'k')}`);
      } else {
        lines.push(`  ${flag('-an')}`);
      }
      lines.push(`  ${T('tok-file', `output.${outputExt}`)}`);
    } else {
      lines.push(`  ${flag('-f')} ${val(outputExt === 'webm' ? 'webm' : 'mp4')} ${T('tok-file', nullDevice())}`);
    }

    return lines.join('\n');
  };

  let html = '';
  if (passes === 1) {
    html = buildPassLines(1);
  } else {
    html  = T('tok-com', '# Pass 1') + '\n';
    html += buildPassLines(1);
    html += '\n\n';
    html += T('tok-com', '# Pass 2') + '\n';
    html += buildPassLines(2);
  }

  document.getElementById('ffmpegCode').innerHTML = html;
}

// ── Copy Helpers ──────────────────────────────────────────────────────────────

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const ta = Object.assign(document.createElement('textarea'), { value: text });
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(ta);
  ta.select();
  try {
    return document.execCommand('copy');
  } finally {
    ta.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function clipboardWrite(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

function flashEl(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 700);
}

let toastTimer;
let lastToastMessage = '';
function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  let announced = msg;
  if (announced === lastToastMessage) announced += '\u00A0';
  lastToastMessage = announced;

  t.textContent = '';
  t.classList.add('show');
  requestAnimationFrame(() => {
    t.textContent = announced;
  });

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
    t.textContent = '';
  }, 2400);
}

async function copyMain() {
  const text = `-b:v ${toFfmpegBitrate(rawBitrate)}`;
  const ok = await clipboardWrite(text);
  flashEl('bitrateVal');
  showToast(ok ? `Copied: ${text}` : 'Copy failed');
}

async function copyStat(id, type) {
  const mbps = type === 'min' ? rawMin : rawMax;
  const flag = type === 'min' ? '-minrate' : '-maxrate';
  const text = `${flag} ${toFfmpegBitrate(mbps)}`;
  const ok = await clipboardWrite(text);
  flashEl(id);
  showToast(ok ? `Copied: ${text}` : 'Copy failed');
}

function buildPlainCommand(width, height) {
  const d = buildCommandParts(width, height);
  const { codec, pixFmt, outputExt, extraPairs, bv, minV, maxV, buf, fpsVal, hw, passes, noVbr, audioKbps } = d;

  const hwFlags = hw === 'nvgpu'    ? '-hwaccel cuda '
                : hw === 'amdgpu'   ? '-hwaccel d3d11va '
                : hw === 'intelgpu' ? '-hwaccel qsv '
                : '';
  const extras  = extraPairs.map(([f, v]) => `${f} ${v}`).join(' ');
  const base    = `ffmpeg ${hwFlags}-i input.mp4 -vcodec ${codec} ${extras} -vf scale=${width}:${height} -r ${fpsVal} -pix_fmt ${pixFmt}`;
  const tail    = noVbr
    ? `-b:v ${bv} -minrate ${minV} -bufsize ${buf}`
    : `-b:v ${bv} -minrate ${minV} -maxrate ${maxV} -bufsize ${buf}`;
  const audioPart = audioKbps > 0 ? `-acodec aac -b:a ${audioKbps}k` : '-an';

  if (passes === 1) {
    return `${base} ${tail} ${audioPart} output.${outputExt}`.replace(/\s+/g, ' ').trim();
  }

  const p1 = `${base} -pass 1 -an ${tail} -f ${outputExt === 'webm' ? 'webm' : 'mp4'} ${nullDevice()}`.replace(/\s+/g, ' ').trim();
  const p2 = `${base} -pass 2 ${tail} ${audioPart} output.${outputExt}`.replace(/\s+/g, ' ').trim();
  return `${p1} && ${p2}`;
}

// ── Duration & File Size Calculator ──────────────────────────────────────────

function getAudioKbps() {
  const el = document.getElementById('audioBitrate');
  return el ? (parseInt(el.value, 10) || 0) : 192;
}

function getDurationSeconds() {
  const h = Math.max(0, parseInt(document.getElementById('durH')?.value, 10) || 0);
  const m = Math.max(0, parseInt(document.getElementById('durM')?.value, 10) || 0);
  const s = Math.max(0, parseInt(document.getElementById('durS')?.value, 10) || 0);
  return (h * 3600) + (m * 60) + s;
}

function formatDurationText(totalSec) {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

function updateDurationCalculator() {
  const totalSec  = getDurationSeconds();
  const audioKbps = getAudioKbps();

  const videoBitsPerSec  = rawBitrate * 1_000_000;
  const videoBytesPerSec = videoBitsPerSec / 8;

  const audioBitsPerSec  = audioKbps * 1_000;
  const audioBytesPerSec = audioBitsPerSec / 8;

  const totalBytesPerSec = videoBytesPerSec + audioBytesPerSec;

  const secFmt = fmtSize(totalBytesPerSec);
  const calcSecRate = document.getElementById('calcSecRate');
  if (calcSecRate) calcSecRate.textContent = `${secFmt}/s`;

  const calcDetailSec = document.getElementById('calcDetailSec');
  if (calcDetailSec) calcDetailSec.textContent = `${secFmt}/s`;

  const totalBytes = totalBytesPerSec * totalSec;
  const videoBytes = videoBytesPerSec * totalSec;
  const audioBytes = audioBytesPerSec * totalSec;

  const minBytes = ((rawMin * 1_000_000 / 8) + audioBytesPerSec) * totalSec;
  const maxBytes = ((rawMax * 1_000_000 / 8) + audioBytesPerSec) * totalSec;

  const tf = fmtSizeDetailed(totalBytes);
  const sizeValEl  = document.getElementById('calcFileSizeVal');
  const sizeUnitEl = document.getElementById('calcFileSizeUnit');
  if (sizeValEl && sizeUnitEl) {
    if (totalSec === 0) {
      sizeValEl.textContent  = '0';
      sizeUnitEl.textContent = 'MB';
    } else {
      sizeValEl.textContent  = tf.num;
      sizeUnitEl.textContent = tf.unit;
    }
  }

  const quickEst = document.getElementById('sizeEstQuick');
  if (quickEst) {
    quickEst.textContent = totalSec === 0 ? '0 MB' : fmtSize(totalBytes);
  }

  const videoEl = document.getElementById('calcDetailVideo');
  if (videoEl) videoEl.textContent = fmtSize(videoBytes);

  const audioEl = document.getElementById('calcDetailAudio');
  if (audioEl) audioEl.textContent = audioKbps > 0 ? fmtSize(audioBytes) : 'None';

  const vbrEl = document.getElementById('calcDetailVbr');
  if (vbrEl) {
    vbrEl.textContent = totalSec > 0
      ? `${fmtSize(minBytes)} – ${fmtSize(maxBytes)}`
      : '—';
  }

  const formulaEl = document.getElementById('calcFormula');
  if (formulaEl) {
    if (totalSec > 0) {
      const durStr = formatDurationText(totalSec);
      const audioText = audioKbps > 0 ? ` (+${audioKbps}k audio)` : ' (no audio)';
      formulaEl.textContent = `${totalSec}s (${durStr}) × ${secFmt}/s${audioText}`;
    } else {
      formulaEl.textContent = 'Enter duration above to calculate expected size.';
    }
  }
}

function onDurationInput() {
  const sec = getDurationSeconds();
  document.querySelectorAll('.dur-preset-btn').forEach(btn => {
    const active = parseInt(btn.dataset.dur, 10) === sec;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  updateDurationCalculator();
}

function selectDurationPreset(btn) {
  const h = parseInt(btn.dataset.h, 10) || 0;
  const m = parseInt(btn.dataset.m, 10) || 0;
  const s = parseInt(btn.dataset.s, 10) || 0;

  const durHEl = document.getElementById('durH');
  const durMEl = document.getElementById('durM');
  const durSEl = document.getElementById('durS');
  if (durHEl) durHEl.value = h;
  if (durMEl) durMEl.value = m;
  if (durSEl) durSEl.value = s;

  document.querySelectorAll('.dur-preset-btn').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });

  updateDurationCalculator();
}

function onAudioChange() {
  const { width, height } = getActiveResolution();
  updateDurationCalculator();
  updateFfmpegBlock(width, height);
}

function scrollToSizeCalc() {
  const el = document.getElementById('sizeCalcSection');
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashEl('calcFileSizeVal');
  }
}

async function copySize(id, label) {
  const el = document.getElementById(id);
  if (!el) return;
  const text = el.textContent.trim();
  const ok = await clipboardWrite(text);
  flashEl(id);
  showToast(ok ? `Copied ${label || 'Size'}: ${text}` : 'Copy failed');
}

async function copyCalculatedSize() {
  const val = document.getElementById('calcFileSizeVal')?.textContent.trim();
  const unit = document.getElementById('calcFileSizeUnit')?.textContent.trim();
  if (!val || val === '—') return;
  const text = `${val} ${unit}`;
  const ok = await clipboardWrite(text);
  flashEl('calcFileSizeVal');
  showToast(ok ? `Copied file size: ${text}` : 'Copy failed');
}

let ffmpegBtnTimer;
async function copyFfmpeg() {
  const { width, height } = getActiveResolution();
  const plain = buildPlainCommand(width, height);
  const ok = await clipboardWrite(plain);

  const btn = document.getElementById('ffmpegCopyBtn');
  const label = document.getElementById('ffmpegCopyLabel');
  if (btn && label) {
    clearTimeout(ffmpegBtnTimer);
    btn.removeAttribute('data-copied');
    void btn.offsetWidth;
    if (ok) {
      btn.setAttribute('data-copied', '');
      label.textContent = 'Copied!';
    }
    ffmpegBtnTimer = setTimeout(() => {
      btn.removeAttribute('data-copied');
      label.textContent = 'Copy command';
    }, 1800);
  }
  showToast(ok ? 'One-liner copied!' : 'Copy failed');
}

// ── HW Codec Support Warning ────────────────────────────────────────────────

function updateHwWarning() {
  const el = document.getElementById('hwWarn');
  const textEl = document.getElementById('hwWarnText');
  if (!el || !textEl) return;

  if (currentHw !== 'cpu' && !isHwSupported(currentFfCodec, currentHw)) {
    textEl.textContent = `${currentCodecName} does not support hardware encoding on ${HW_LABELS[currentHw]} — command generated for CPU encoder (${currentFfCodec}).`;
    el.hidden = false;
    return;
  }

  if (currentFfCodec === 'libsvtav1' && currentHw !== 'cpu' && rawGpuRenderer) {
    if (!isAv1HwEncodeSupported(currentHw, rawGpuRenderer)) {
      const genNote = {
        nvgpu:    'only RTX 40xx (Ada) and RTX 50xx (Blackwell)',
        amdgpu:   'only RX 7000 (RDNA 3) and RX 9000 (RDNA 4)',
        intelgpu: 'only Arc A-series and B-series (discrete GPUs)',
      }[currentHw] || '';
      textEl.textContent = `AV1 encode: Your ${HW_LABELS[currentHw]} generation does not support AV1 hardware encoding (${genNote}).`;
      el.hidden = false;
      return;
    }
  }

  el.hidden = true;
}

// ── Event Binding & Init ──────────────────────────────────────────────────────

function bindEvents() {
  document.getElementById('themeToggle')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const next = current === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try {
      localStorage.setItem('bitrate-calc-theme', next);
    } catch {
      // ignore storage errors
    }
  });

  document.getElementById('resolution')?.addEventListener('change', onResChange);
  document.getElementById('fps')?.addEventListener('change', onFpsChange);
  document.getElementById('customW')?.addEventListener('input', calculate);
  document.getElementById('customH')?.addEventListener('input', calculate);
  document.getElementById('customFps')?.addEventListener('input', calculate);

  document.querySelectorAll('.codec-btn').forEach(btn => {
    btn.addEventListener('click', () => selectCodec(btn));
  });

  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => setQuality(parseInt(btn.dataset.q, 10), btn));
  });

  document.getElementById('quality')?.addEventListener('input', onSliderChange);

  ['durH', 'durM', 'durS'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', onDurationInput);
  });

  document.getElementById('audioBitrate')?.addEventListener('change', onAudioChange);

  document.querySelectorAll('.dur-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => selectDurationPreset(btn));
  });

  document.querySelectorAll('[data-hw]').forEach(btn => {
    btn.addEventListener('click', () => selectHw(btn));
  });

  document.querySelectorAll('[data-pass]').forEach(btn => {
    btn.addEventListener('click', () => selectPass(btn));
  });

  document.querySelectorAll('[data-os]').forEach(btn => {
    btn.addEventListener('click', () => selectOs(btn));
  });

  document.getElementById('copyMainBtn')?.addEventListener('click', copyMain);
  document.getElementById('copyMinBtn')?.addEventListener('click', () => copyStat('bitrateMin', 'min'));
  document.getElementById('copyMaxBtn')?.addEventListener('click', () => copyStat('bitrateMax', 'max'));
  document.getElementById('copySizeSecBtn')?.addEventListener('click', () => copySize('sizePerSec', 'Size / sec'));
  document.getElementById('copySizeMinBtn')?.addEventListener('click', () => copySize('sizePerMin', 'Size / min'));
  document.getElementById('copySizeHourBtn')?.addEventListener('click', () => copySize('sizePerHour', 'Size / hour'));
  document.getElementById('jumpSizeBtn')?.addEventListener('click', scrollToSizeCalc);
  document.getElementById('copyCalcSizeBtn')?.addEventListener('click', copyCalculatedSize);
  document.getElementById('ffmpegCopyBtn')?.addEventListener('click', copyFfmpeg);
}

initTheme();
currentOs = detectOs();
setOsButton(currentOs);

currentHw = detectGpu();
setHwButton(currentHw);

bindEvents();
calculate();
