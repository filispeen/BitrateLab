import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BYTES_PER_MIB,
  MIN_VIDEO_BITRATE_KBPS,
  buildCompressionPlan,
  buildFfmpegArgs,
  computeTighterBitrate,
  parseFfmpegEncoders,
  resolveBrowserCodec,
  sanitizeOutputFilename,
} from './compression-plan';

test('compression plan solves accurate video bitrates across 8/10/25/50/100 MiB targets', () => {
  const targetsMiB = [8, 10, 25, 50, 100];
  for (const mib of targetsMiB) {
    const targetSizeBytes = mib * BYTES_PER_MIB;
    const plan = buildCompressionPlan({
      durationSec: 60,
      targetSizeBytes,
      selectedCodec: 'h264',
      audioBitrateKbps: 128,
      includeAudio: true,
      passMode: '2pass',
      maxHeight: null,
    });

    assert.equal(plan.status !== 'error', true, `${mib} MiB should be valid`);
    assert.ok(plan.videoBitrateKbps >= MIN_VIDEO_BITRATE_KBPS);

    // Back-calculate total muxed size including overhead; must not exceed targetSizeBytes
    const totalKbps = (plan.videoBitrateKbps + plan.effectiveAudioBitrateKbps) * (1 + plan.overheadRatio);
    const estimatedBytes = (totalKbps * 1000 * plan.durationSec) / 8;
    assert.ok(
      estimatedBytes <= targetSizeBytes,
      `${mib} MiB plan estimated ${estimatedBytes} > target ${targetSizeBytes}`
    );
    // And should stay tight (within 1% below target given floor rounding)
    assert.ok(
      estimatedBytes >= targetSizeBytes * 0.99,
      `${mib} MiB plan estimated ${estimatedBytes} too far under target ${targetSizeBytes}`
    );
  }
});

test('compression plan supports includeAudio=false and reserves 0 audio kbps', () => {
  const withAudio = buildCompressionPlan({
    durationSec: 60,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'h264',
    audioBitrateKbps: 192,
    includeAudio: true,
    passMode: '2pass',
    maxHeight: null,
  });

  const withoutAudio = buildCompressionPlan({
    durationSec: 60,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'h264',
    audioBitrateKbps: 192,
    includeAudio: false,
    passMode: '2pass',
    maxHeight: null,
  });

  assert.equal(withoutAudio.effectiveAudioBitrateKbps, 0);
  assert.ok(withoutAudio.videoBitrateKbps > withAudio.videoBitrateKbps);
  assert.ok(Math.abs(withoutAudio.videoBitrateKbps - withAudio.videoBitrateKbps - 192) <= 1);
});

test('compression plan blocks durationSec <= 0 and video bitrate < 50 kbps', () => {
  const badDuration = buildCompressionPlan({
    durationSec: 0,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'h264',
    audioBitrateKbps: 128,
    includeAudio: true,
    passMode: '2pass',
    maxHeight: null,
  });
  assert.equal(badDuration.status, 'error');
  assert.equal(badDuration.videoBitrateKbps, 0);

  const tinyTarget = buildCompressionPlan({
    durationSec: 600,
    targetSizeBytes: 1 * BYTES_PER_MIB, // ~13.9 kbps total budget
    selectedCodec: 'h264',
    audioBitrateKbps: 128,
    includeAudio: true,
    passMode: '2pass',
    maxHeight: null,
  });
  assert.equal(tinyTarget.status, 'error');
  assert.ok(tinyTarget.advice && tinyTarget.advice.length > 0);
  assert.throws(() => buildFfmpegArgs(tinyTarget, 'in.mp4', 'out.mp4'));
});

test('resolveBrowserCodec deterministically maps all built-in and hardware GPU encoders', () => {
  const hwH264 = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox', 'h264_vaapi'];
  for (const enc of hwH264) {
    const m = resolveBrowserCodec('custom', enc);
    assert.equal(m.wasmEncoder, 'libx264');
    assert.equal(m.containerExt, 'mp4');
    assert.equal(m.audioEncoder, 'aac');
    assert.equal(m.mappedFromHardware, true);
    assert.ok(m.extraOutputArgs.includes('+faststart'));
  }

  const hwH265 = ['hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'hevc_videotoolbox', 'h265_vaapi'];
  for (const enc of hwH265) {
    const m = resolveBrowserCodec('custom', enc);
    assert.equal(m.wasmEncoder, 'libx265');
    assert.equal(m.containerExt, 'mp4');
    assert.equal(m.audioEncoder, 'aac');
    assert.equal(m.mappedFromHardware, true);
    assert.ok(m.extraOutputArgs.includes('hvc1'));
  }

  const vp9 = resolveBrowserCodec('vp9');
  assert.equal(vp9.wasmEncoder, 'libvpx-vp9');
  assert.equal(vp9.containerExt, 'webm');
  assert.equal(vp9.audioEncoder, 'libopus');
  assert.equal(vp9.mappedFromHardware, false);

  // AV1 chooses encoder based on active WASM build support
  const av1Aom = resolveBrowserCodec('av1', undefined, ['libx264', 'libaom-av1']);
  assert.equal(av1Aom.wasmEncoder, 'libaom-av1');
  assert.equal(av1Aom.containerExt, 'webm');

  const av1Svt = resolveBrowserCodec('av1', undefined, ['libx264', 'libsvtav1']);
  assert.equal(av1Svt.wasmEncoder, 'libsvtav1');
  assert.equal(av1Svt.containerExt, 'mp4');
  assert.equal(av1Svt.supportsMaxrate, false);

  // Mezzanine/lossless fallback honestly to libx264
  const prores = resolveBrowserCodec('prores_422');
  assert.equal(prores.wasmEncoder, 'libx264');
  assert.equal(prores.fallbackFromUnsupported, true);
  assert.ok(prores.mappingNote && prores.mappingNote.length > 0);
});

test('buildFfmpegArgs generates valid 2-pass, 1-pass, and even-dimension scale filter args', () => {
  const plan2p = buildCompressionPlan({
    durationSec: 30,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'h264',
    audioBitrateKbps: 128,
    includeAudio: true,
    passMode: '2pass',
    maxHeight: 720,
  });

  const args2p = buildFfmpegArgs(plan2p, 'input.mp4', 'output.mp4', 'ffmpeg2pass-1');
  assert.equal(args2p.passMode, '2pass');
  assert.ok(args2p.pass1Args?.includes('-an'));
  assert.ok(args2p.pass1Args?.includes('/dev/null'));
  assert.ok(args2p.pass1Args?.includes('scale=-2:min(ih\\,720)'));
  assert.ok(args2p.pass2Args?.includes('-pass'));
  assert.ok(args2p.pass2Args?.includes('2'));
  assert.ok(args2p.pass2Args?.includes('-movflags'));
  assert.ok(args2p.pass2Args?.includes('+faststart'));

  const plan1pNoAudio = buildCompressionPlan({
    durationSec: 30,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'vp9',
    audioBitrateKbps: 128,
    includeAudio: false,
    passMode: '1pass',
    maxHeight: null,
  });
  const args1p = buildFfmpegArgs(plan1pNoAudio, 'input.mp4', 'output.webm');
  assert.equal(args1p.passMode, '1pass');
  assert.ok(args1p.singlePassArgs?.includes('-maxrate'));
  assert.ok(args1p.singlePassArgs?.includes('-bufsize'));
  assert.ok(args1p.singlePassArgs?.includes('-an'));
  assert.equal(args1p.singlePassArgs?.includes('-vf'), false);
});

test('computeTighterBitrate applies 3% safety margin on overshoot and respects 50 kbps floor', () => {
  const tighter = computeTighterBitrate(1000, 10_500_000, 10_000_000);
  // 1000 * (10 / 10.5) * 0.97 = 923.8 -> 923
  assert.equal(tighter, 923);

  const clamped = computeTighterBitrate(80, 100_000_000, 1_000_000);
  assert.equal(clamped, MIN_VIDEO_BITRATE_KBPS);

  const alreadyUnder = computeTighterBitrate(1000, 9_500_000, 10_000_000);
  assert.equal(alreadyUnder, 1000);
});

test('sanitizeOutputFilename builds deterministic safe filename', () => {
  assert.equal(
    sanitizeOutputFilename('My Summer Clip (4K)!.mov', '8MiB', 'h264', 'mp4'),
    'My_Summer_Clip_4K_8MiB_h264.mp4'
  );
  assert.equal(
    sanitizeOutputFilename('   .mp4', '25MiB', 'libvpx-vp9', '.webm'),
    'video_25MiB_libvpx-vp9.webm'
  );
  assert.equal(
    sanitizeOutputFilename('відео кліп.mkv', '10MiB', 'h265', 'mp4'),
    'video_10MiB_h265.mp4'
  );
});

test('parseFfmpegEncoders parses encoder names from ffmpeg -encoders output', () => {
  const encoders = parseFfmpegEncoders([
    'Encoders:',
    ' V..... = Video',
    ' ------',
    ' V..... libx264              libx264 H.264 / AVC / MPEG-4 AVC',
    ' V..... libvpx-vp9           libvpx VP9 (codec vp9)',
    ' A..... aac                  AAC (Advanced Audio Coding)',
  ]);
  assert.deepEqual(encoders, ['libx264', 'libvpx-vp9', 'aac']);
});

test('buildFfmpegArgs configures x265-params for 2-pass libx265 and 48kHz resampling for libopus', () => {
  const planH265 = buildCompressionPlan({
    durationSec: 30,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'h265',
    audioBitrateKbps: 128,
    includeAudio: true,
    passMode: '2pass',
    maxHeight: null,
  });
  const argsH265 = buildFfmpegArgs(planH265, 'in.mp4', 'out.mp4', 'ffmpeg2pass-9');
  assert.ok(argsH265.pass1Args?.includes('-x265-params'));
  assert.ok(argsH265.pass1Args?.includes('pass=1:stats=ffmpeg2pass-9-0.log'));
  assert.ok(argsH265.pass2Args?.includes('pass=2:stats=ffmpeg2pass-9-0.log'));
  assert.ok(argsH265.pass2Args?.includes('-tag:v'));
  assert.ok(argsH265.pass2Args?.includes('hvc1'));

  const planVp9Audio = buildCompressionPlan({
    durationSec: 30,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec: 'vp9',
    audioBitrateKbps: 96,
    includeAudio: true,
    passMode: '1pass',
    maxHeight: null,
  });
  const argsVp9 = buildFfmpegArgs(planVp9Audio, 'in.mp4', 'out.webm');
  assert.ok(argsVp9.singlePassArgs?.includes('libopus'));
  assert.ok(argsVp9.singlePassArgs?.includes('-ar'));
  assert.ok(argsVp9.singlePassArgs?.includes('48000'));
});

