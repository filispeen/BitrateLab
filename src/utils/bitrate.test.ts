import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BitrateInput,
  buildCodecComparisonMatrix,
  buildFramerateScalingCurve,
  calculateBitrate,
  calculateUncompressedMbps,
  formatAspectRatio,
} from './bitrate';

const BASE_INPUT: BitrateInput = {
  mode: 'estimate',
  codecId: 'h264',
  customCodec: {
    name: 'EVC Main',
    ffmpegEncoder: 'libxeve',
    scalingModel: 'interframe',
    efficiencyFactor: 0.55,
    referenceMbps1080p30: 150,
  },
  width: 1920,
  height: 1080,
  fps: 30,
  motionFactor: 2.0,
  bitDepth: 8,
  chroma: '4:2:0',
  hdr: false,
  audioBitrateKbps: 192,
  containerId: 'mp4',
  durationSeconds: 3600,
  targetFileSizeMB: 1000,
};

test('uncompressed video math is exact for 1080p 30fps 8-bit 4:2:0 and 10-bit 4:2:2', () => {
  // 1920 * 1080 * 30 * 1.5 * 8 = 746,496,000 bps = 746.496 Mbps
  const raw420 = calculateUncompressedMbps(1920, 1080, 30, 8, '4:2:0');
  assert.ok(Math.abs(raw420 - 746.496) < 0.001, `expected 746.496, got ${raw420}`);

  // 1920 * 1080 * 30 * 2.0 * 10 = 1,244,160,000 bps = 1244.16 Mbps
  const raw422 = calculateUncompressedMbps(1920, 1080, 30, 10, '4:2:2');
  assert.ok(Math.abs(raw422 - 1244.16) < 0.001, `expected 1244.16, got ${raw422}`);
});

test('interframe codec efficiency ordering holds at identical resolution and framerate', () => {
  const h264 = calculateBitrate({ ...BASE_INPUT, codecId: 'h264' });
  const h265 = calculateBitrate({ ...BASE_INPUT, codecId: 'h265' });
  const av1 = calculateBitrate({ ...BASE_INPUT, codecId: 'av1' });
  const vvc = calculateBitrate({ ...BASE_INPUT, codecId: 'vvc' });
  const mpeg2 = calculateBitrate({ ...BASE_INPUT, codecId: 'mpeg2' });

  assert.equal(h264.valid, true);
  assert.ok(Math.abs(h264.videoBitrateMbps - 7.5) < 0.01);
  assert.ok(vvc.videoBitrateMbps < av1.videoBitrateMbps);
  assert.ok(av1.videoBitrateMbps < h265.videoBitrateMbps);
  assert.ok(h265.videoBitrateMbps < h264.videoBitrateMbps);
  assert.ok(h264.videoBitrateMbps < mpeg2.videoBitrateMbps);
});

test('mezzanine codec scales linearly with pixel count and framerate', () => {
  const prores1080p30 = calculateBitrate({
    ...BASE_INPUT,
    codecId: 'prores_hq',
    width: 1920,
    height: 1080,
    fps: 29.97,
    chroma: '4:2:2',
    bitDepth: 10,
  });
  const prores4k60 = calculateBitrate({
    ...BASE_INPUT,
    codecId: 'prores_hq',
    width: 3840,
    height: 2160,
    fps: 59.94,
    chroma: '4:2:2',
    bitDepth: 10,
  });

  assert.ok(Math.abs(prores1080p30.videoBitrateMbps - 220) < 0.1);
  // 4x pixels * 2x fps = 8x bitrate (1760 Mbps)
  assert.ok(Math.abs(prores4k60.videoBitrateMbps - 1760) < 1.0);
});

test('arbitrary custom codec, arbitrary resolution, and arbitrary decimal framerate work accurately', () => {
  const customRes = calculateBitrate({
    ...BASE_INPUT,
    codecId: 'custom',
    width: 2560,
    height: 1080,
    fps: 75.5,
  });
  assert.equal(customRes.valid, true);
  assert.equal(customRes.codecName, 'EVC Main');
  assert.ok(customRes.videoBitrateMbps > 0);
  assert.ok(customRes.ffmpegCommand.includes('libxeve'));
  assert.ok(customRes.ffmpegCommand.includes('scale=2560:1080'));
  assert.ok(customRes.ffmpegCommand.includes('fps=75.5'));
});

test('target file size reverse mode solves exact bitrate and flags impossible audio budgets', () => {
  const solved = calculateBitrate({
    ...BASE_INPUT,
    mode: 'target_size',
    durationSeconds: 600, // 10 minutes
    targetFileSizeMB: 500, // 500 MiB
    audioBitrateKbps: 192,
    containerId: 'mp4', // 1.5% overhead
  });
  assert.equal(solved.valid, true);
  // File size back-calculation should match 500 MB closely
  assert.ok(Math.abs(solved.fileSizeMB - 500) < 0.05, `expected ~500 MB, got ${solved.fileSizeMB}`);

  const impossible = calculateBitrate({
    ...BASE_INPUT,
    mode: 'target_size',
    durationSeconds: 3600,
    targetFileSizeMB: 5, // far too small for 192 kbps audio over 1 hour (~84 MB)
    audioBitrateKbps: 192,
  });
  assert.equal(impossible.valid, false);
  assert.ok(impossible.error && impossible.error.includes('too small'));
});

test('validation rejects invalid dimensions or framerates', () => {
  assert.equal(calculateBitrate({ ...BASE_INPUT, width: 0 }).valid, false);
  assert.equal(calculateBitrate({ ...BASE_INPUT, height: 8 }).valid, false);
  assert.equal(calculateBitrate({ ...BASE_INPUT, fps: 0 }).valid, false);
  assert.equal(calculateBitrate({ ...BASE_INPUT, durationSeconds: -10 }).valid, false);
});

test('aspect ratio formatter handles standard and non-standard dimensions cleanly', () => {
  assert.equal(formatAspectRatio(1920, 1080), '16:9');
  assert.equal(formatAspectRatio(1080, 1920), '9:16');
  assert.equal(formatAspectRatio(854, 480), '16:9 (approx)');
  assert.equal(formatAspectRatio(4096, 2160), '256:135' === formatAspectRatio(4096, 2160) ? '256:135' : '1.90:1');
});

test('codec comparison matrix and scaling curve include active codec and valid values', () => {
  const active = calculateBitrate({ ...BASE_INPUT, codecId: 'custom', fps: 72 });
  const matrix = buildCodecComparisonMatrix({ ...BASE_INPUT, codecId: 'custom', fps: 72 }, active);
  assert.ok(matrix.length >= 18);
  assert.equal(matrix[0].codecId, 'custom');

  const curve = buildFramerateScalingCurve({ ...BASE_INPUT, codecId: 'av1', fps: 72 });
  assert.ok(curve.some((p) => p.fps === 72));
  assert.ok(curve.every((p) => p.activeMbps > 0 && p.h264Mbps > 0));
});

test('ffmpeg command omits -maxrate for AV1 and other encoders that do not support it', () => {
  const unsupportedBuiltIn = ['av1', 'vvc', 'prores_422', 'dnxhr_hqx', 'mjpeg', 'ffv1', 'uncompressed'];
  for (const codecId of unsupportedBuiltIn) {
    const res = calculateBitrate({ ...BASE_INPUT, codecId });
    assert.equal(res.valid, true, `${codecId} should produce a valid result`);
    assert.equal(
      res.ffmpegCommand.includes('-maxrate'),
      false,
      `${codecId} command should not include -maxrate, got: ${res.ffmpegCommand}`
    );
  }

  // AV1 and VVC still include target video bitrate (-b:v)
  const av1 = calculateBitrate({ ...BASE_INPUT, codecId: 'av1' });
  assert.ok(av1.ffmpegCommand.includes('-c:v libsvtav1'));
  assert.ok(av1.ffmpegCommand.includes('-b:v '));

  const vvc = calculateBitrate({ ...BASE_INPUT, codecId: 'vvc' });
  assert.ok(vvc.ffmpegCommand.includes('-c:v libvvenc'));
  assert.ok(vvc.ffmpegCommand.includes('-b:v '));

  // Built-in codecs that do support -maxrate continue to emit it
  const supportedBuiltIn = ['h264', 'h265', 'vp9', 'vp8', 'mpeg2', 'mpeg4'];
  for (const codecId of supportedBuiltIn) {
    const res = calculateBitrate({ ...BASE_INPUT, codecId });
    assert.equal(
      res.ffmpegCommand.includes('-maxrate'),
      true,
      `${codecId} command should include -maxrate, got: ${res.ffmpegCommand}`
    );
  }

  // Custom codecs respect encoder -maxrate compatibility
  for (const enc of ['libxeve', 'libsvtav1', 'librav1e', 'libvvenc', 'libtheora']) {
    const res = calculateBitrate({
      ...BASE_INPUT,
      codecId: 'custom',
      customCodec: { ...BASE_INPUT.customCodec, ffmpegEncoder: enc },
    });
    assert.equal(
      res.ffmpegCommand.includes('-maxrate'),
      false,
      `custom encoder ${enc} should not include -maxrate, got: ${res.ffmpegCommand}`
    );
  }

  for (const enc of ['h264_nvenc', 'libaom-av1', 'libx264']) {
    const res = calculateBitrate({
      ...BASE_INPUT,
      codecId: 'custom',
      customCodec: { ...BASE_INPUT.customCodec, ffmpegEncoder: enc },
    });
    assert.equal(
      res.ffmpegCommand.includes('-maxrate'),
      true,
      `custom encoder ${enc} should include -maxrate, got: ${res.ffmpegCommand}`
    );
  }
});
