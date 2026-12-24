import test from 'node:test';
import assert from 'node:assert/strict';
import { BYTES_PER_MIB, buildCompressionPlan } from './compression-plan';
import {
  CompressionController,
  CompressionProgress,
  EngineFsEntry,
  EngineLogEvent,
  EngineProgressEvent,
  LOG_BUFFER_LIMIT,
  LogRingBuffer,
  MAX_INPUT_FILE_BYTES,
  ObjectUrlRegistry,
  TranscoderEngine,
  TranscoderError,
  WasmThreadMode,
  buildWasmLoadCandidates,
  detectMultiThreadSupport,
  getOptimalWasmThreads,
  parseFfmpegProbeLogs,
  probeLocalVideo,
} from './transcoder';
import {
  canFallbackToWebCodecsForMissingFfmpegCodec,
  computeEvenScaledDimensions,
  evaluateWebCodecsEligibility,
  mapFamilyToWebCodecsVideoCodec,
} from './webcodecs-plan';
import {
  WebCodecsCancelledError,
  WebCodecsFallbackError,
  WebCodecsRunner,
} from './webcodecs-engine';

interface MockEngineOptions {
  encoders?: string[];
  outputSize?: number;
  loadError?: Error;
  threadMode?: WasmThreadMode;
  execHandler?: (
    args: string[],
    ctx: {
      emitProgress: (e: EngineProgressEvent) => void;
      emitLog: (e: EngineLogEvent) => void;
      files: Map<string, Uint8Array>;
    }
  ) => Promise<number>;
}

function createMockEngine(opts: MockEngineOptions = {}) {
  let loaded = false;
  let terminated = 0;
  const files = new Map<string, Uint8Array>();
  const deletedPaths: string[] = [];
  const execCalls: string[][] = [];
  const progressHandlers = new Set<(e: EngineProgressEvent) => void>();
  const logHandlers = new Set<(e: EngineLogEvent) => void>();

  const emitProgress = (e: EngineProgressEvent) => progressHandlers.forEach((h) => h(e));
  const emitLog = (e: EngineLogEvent) => logHandlers.forEach((h) => h(e));

  const engine: TranscoderEngine = {
    isLoaded: () => loaded,
    getThreadMode: () => opts.threadMode ?? 'single-thread',
    async load(onDownloadProgress) {
      if (opts.loadError) throw opts.loadError;
      onDownloadProgress?.(50, 'downloading');
      onDownloadProgress?.(100, 'ready');
      loaded = true;
    },
    async getAvailableEncoders() {
      return opts.encoders ?? ['libx264', 'libx265', 'libvpx-vp9', 'aac', 'libopus'];
    },
    async writeFile(path, data) {
      files.set(path, data);
    },
    async exec(args) {
      execCalls.push(args);
      if (opts.execHandler) {
        return opts.execHandler(args, { emitProgress, emitLog, files });
      }
      emitProgress({ progress: 0.5 });
      emitProgress({ progress: 1 });
      const out = args[args.length - 1];
      if (out && out !== '/dev/null') {
        files.set(out, new Uint8Array(opts.outputSize ?? 1024));
      }
      if (args.includes('-pass') && args.includes('1')) {
        const idx = args.indexOf('-passlogfile');
        const prefix = idx >= 0 ? args[idx + 1] : 'ffmpeg2pass';
        files.set(`${prefix}-0.log`, new Uint8Array([1, 2, 3]));
        files.set(`${prefix}-0.log.mbtree`, new Uint8Array([4, 5, 6]));
      }
      return 0;
    },
    async readFile(path) {
      const data = files.get(path);
      if (!data) throw new Error(`ENOENT: ${path}`);
      return data;
    },
    async deleteFile(path) {
      deletedPaths.push(path);
      files.delete(path);
    },
    async listDir(): Promise<EngineFsEntry[]> {
      return Array.from(files.keys()).map((name) => ({ name, isDir: false }));
    },
    terminate() {
      terminated += 1;
      loaded = false;
      files.clear();
    },
    onProgress(handler) {
      progressHandlers.add(handler);
      return () => progressHandlers.delete(handler);
    },
    onLog(handler) {
      logHandlers.add(handler);
      return () => logHandlers.delete(handler);
    },
  };

  return {
    engine,
    files,
    deletedPaths,
    execCalls,
    getTerminatedCount: () => terminated,
    emitProgress,
    emitLog,
  };
}

function makePlan(passMode: '1pass' | '2pass' = '2pass', selectedCodec = 'h264') {
  return buildCompressionPlan({
    durationSec: 30,
    targetSizeBytes: 8 * BYTES_PER_MIB,
    selectedCodec,
    audioBitrateKbps: 128,
    includeAudio: true,
    passMode,
    maxHeight: null,
  });
}

function makeFile(sizeBytes = 10 * BYTES_PER_MIB, name = 'sample.mp4') {
  return new File([new Uint8Array(Math.min(sizeBytes, 1024))], name, { type: 'video/mp4' });
}

test('CompressionController executes 2-pass happy path with 0-50 / 50-100 progress and cleans virtual FS', async () => {
  const mock = createMockEngine({ outputSize: 7 * BYTES_PER_MIB });
  const controller = new CompressionController(mock.engine);
  const progressEvents: CompressionProgress[] = [];

  const result = await controller.run({
    file: makeFile(),
    plan: makePlan('2pass'),
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(mock.execCalls.length, 2);
  assert.equal(result.withinTarget, true);
  assert.ok(result.deltaBytes < 0);
  assert.equal(result.wasmEncoder, 'libx264');

  const pass1Percents = progressEvents.filter((e) => e.phase === 'pass1').map((e) => e.percent);
  const pass2Percents = progressEvents.filter((e) => e.phase === 'pass2').map((e) => e.percent);
  assert.ok(pass1Percents.every((p) => p >= 0 && p <= 50));
  assert.ok(pass2Percents.every((p) => p >= 50 && p <= 100));

  // Virtual FS must be completely empty after completion (input, pass logs, output deleted)
  assert.equal(mock.files.size, 0);
  assert.ok(mock.deletedPaths.some((p) => p.endsWith('-0.log')));
  assert.ok(mock.deletedPaths.some((p) => p.endsWith('-0.log.mbtree')));
  assert.ok(mock.deletedPaths.some((p) => p.startsWith('in_')));
  assert.ok(mock.deletedPaths.some((p) => p.startsWith('out_')));
});

test('CompressionController executes 1-pass happy path and detects overshoot accurately', async () => {
  const mock = createMockEngine({ outputSize: 9 * BYTES_PER_MIB });
  const controller = new CompressionController(mock.engine);
  const progressEvents: CompressionProgress[] = [];

  const result = await controller.run({
    file: makeFile(),
    plan: makePlan('1pass'),
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(mock.execCalls.length, 1);
  assert.equal(result.withinTarget, false);
  assert.equal(result.deltaBytes, 1 * BYTES_PER_MIB);
  assert.equal(mock.files.size, 0);
  assert.ok(progressEvents.some((e) => e.phase === 'encoding' && e.percent === 100));
});

test('CompressionController cancels mid-Pass 1, ignores stale callbacks, and allows clean retry', async () => {
  const pass1Gate: { resolve: ((code: number) => void) | null } = { resolve: null };
  let callIndex = 0;

  const mock = createMockEngine({
    async execHandler(args, ctx) {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise<number>((resolve) => {
          pass1Gate.resolve = resolve;
        });
      }
      ctx.emitProgress({ progress: 1 });
      const out = args[args.length - 1];
      if (out && out !== '/dev/null') ctx.files.set(out, new Uint8Array(2048));
      return 0;
    },
  });

  const controller = new CompressionController(mock.engine);
  const job1Progress: CompressionProgress[] = [];

  const job1Promise = controller.run({
    file: makeFile(),
    plan: makePlan('2pass'),
    onProgress: (ev) => job1Progress.push(ev),
  });

  // Wait until pass 1 has actually started
  await new Promise((r) => setTimeout(r, 15));
  const countBeforeCancel = job1Progress.length;

  controller.cancel();
  assert.equal(mock.getTerminatedCount(), 1);
  assert.equal(controller.running, false);

  // Stale callback fired AFTER cancel must be ignored
  mock.emitProgress({ progress: 0.77 });
  mock.emitLog({ type: 'stderr', message: 'stale log after cancel' });
  assert.equal(job1Progress.length, countBeforeCancel);

  pass1Gate.resolve?.(0);
  await assert.rejects(
    job1Promise,
    (err: unknown) => err instanceof TranscoderError && err.code === 'JOB_CANCELLED'
  );

  // Subsequent run must succeed cleanly
  const retry = await controller.run({
    file: makeFile(),
    plan: makePlan('1pass'),
  });
  assert.equal(retry.outputBytes, 2048);
  assert.equal(mock.files.size, 0);
});

test('CompressionController cancels mid-Pass 2, ignores stale callbacks, and cleans state for retry', async () => {
  const pass2Gate: { resolve: ((code: number) => void) | null } = { resolve: null };
  let callIndex = 0;

  const mock = createMockEngine({
    async execHandler(args, ctx) {
      callIndex += 1;
      if (callIndex === 1) {
        // Pass 1 finishes cleanly
        ctx.emitProgress({ progress: 1 });
        ctx.files.set('ffmpeg2pass-1-0.log', new Uint8Array([1, 2]));
        return 0;
      }
      if (callIndex === 2) {
        // Pass 2 pauses mid-way so cancel() hits during Pass 2
        ctx.emitProgress({ progress: 0.3 });
        return new Promise<number>((resolve) => {
          pass2Gate.resolve = resolve;
        });
      }
      ctx.emitProgress({ progress: 1 });
      const out = args[args.length - 1];
      if (out && out !== '/dev/null') ctx.files.set(out, new Uint8Array(4096));
      return 0;
    },
  });

  const controller = new CompressionController(mock.engine);
  const job1Progress: CompressionProgress[] = [];

  const job1Promise = controller.run({
    file: makeFile(),
    plan: makePlan('2pass'),
    onProgress: (ev) => job1Progress.push(ev),
  });

  // Wait until Pass 2 has started
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(job1Progress.some((p) => p.phase === 'pass2'));
  const countBeforeCancel = job1Progress.length;

  controller.cancel();
  assert.equal(mock.getTerminatedCount(), 1);
  assert.equal(controller.running, false);

  // Stale Pass 2 progress after cancel must be dropped
  mock.emitProgress({ progress: 0.95 });
  assert.equal(job1Progress.length, countBeforeCancel);

  pass2Gate.resolve?.(0);
  await assert.rejects(
    job1Promise,
    (err: unknown) => err instanceof TranscoderError && err.code === 'JOB_CANCELLED'
  );

  // Clean retry succeeds immediately
  const retry = await controller.run({
    file: makeFile(),
    plan: makePlan('1pass'),
  });
  assert.equal(retry.outputBytes, 4096);
  assert.equal(mock.files.size, 0);
});

test('CompressionController blocks concurrent jobs with JOB_ALREADY_RUNNING', async () => {
  const gate: { release: (() => void) | null } = { release: null };
  const mock = createMockEngine({
    async execHandler() {
      await new Promise<void>((r) => {
        gate.release = r;
      });
      return 0;
    },
  });

  const controller = new CompressionController(mock.engine);
  const first = controller.run({ file: makeFile(), plan: makePlan('1pass') });
  await new Promise((r) => setTimeout(r, 10));

  await assert.rejects(
    controller.run({ file: makeFile(), plan: makePlan('1pass') }),
    (err: unknown) => err instanceof TranscoderError && err.code === 'JOB_ALREADY_RUNNING'
  );

  gate.release?.();
  await assert.rejects(first); // mock didn't create output file; confirms cleanup & unlock
  assert.equal(controller.running, false);
});

test('CompressionController fails with CODEC_UNAVAILABLE_IN_BROWSER and suggests alternatives', async () => {
  const mock = createMockEngine({ encoders: ['libx264', 'libvpx-vp9', 'aac', 'libopus'] });
  const controller = new CompressionController(mock.engine);

  await assert.rejects(
    controller.run({ file: makeFile(), plan: makePlan('2pass', 'h265') }),
    (err: unknown) =>
      err instanceof TranscoderError &&
      err.code === 'CODEC_UNAVAILABLE_IN_BROWSER' &&
      Array.isArray(err.suggestions) &&
      err.suggestions.some((s) => s.includes('H.264'))
  );
  assert.equal(mock.execCalls.length, 0);
});

test('CompressionController surfaces ENGINE_LOAD_FAILED and cleans up on ENCODING_FAILED', async () => {
  const loadFailMock = createMockEngine({ loadError: new Error('CDN offline') });
  const c1 = new CompressionController(loadFailMock.engine);
  await assert.rejects(c1.run({ file: makeFile(), plan: makePlan('1pass') }), /CDN offline/);

  const encodeFailMock = createMockEngine({
    async execHandler(args, ctx) {
      ctx.files.set('ffmpeg2pass-1-0.log', new Uint8Array([1]));
      return 1;
    },
  });
  const c2 = new CompressionController(encodeFailMock.engine);
  await assert.rejects(
    c2.run({ file: makeFile(), plan: makePlan('2pass') }),
    (err: unknown) => err instanceof TranscoderError && err.code === 'ENCODING_FAILED'
  );
  assert.equal(encodeFailMock.files.size, 0);
});

test('probeLocalVideo rejects files over 1 GiB and parses FFmpeg fallback logs', async () => {
  const fakeHugeFile = { name: 'huge.mp4', size: MAX_INPUT_FILE_BYTES + 1 } as File;
  await assert.rejects(
    probeLocalVideo(fakeHugeFile),
    (err: unknown) => err instanceof TranscoderError && err.code === 'FILE_TOO_LARGE_MEMFS'
  );

  const parsed = parseFfmpegProbeLogs([
    '  Duration: 00:02:15.50, start: 0.000000, bitrate: 1500 kb/s',
    '  Stream #0:0(und): Video: h264 (High), yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], 30 fps',
  ]);
  assert.equal(parsed.durationSec, 135.5);
  assert.equal(parsed.width, 1920);
  assert.equal(parsed.height, 1080);

  // Fallback probe cleans up temporary input file
  const probeMock = createMockEngine({
    async execHandler(_args, ctx) {
      ctx.emitLog({
        type: 'stderr',
        message: '  Duration: 00:00:42.00, start: 0.000000, bitrate: 900 kb/s',
      });
      ctx.emitLog({
        type: 'stderr',
        message: '  Stream #0:0: Video: vp9, yuv420p, 1280x720, 24 fps',
      });
      return 1;
    },
  });
  const meta = await probeLocalVideo(makeFile(2048, 'clip.mkv'), probeMock.engine);
  assert.equal(meta.source, 'ffmpeg');
  assert.equal(meta.durationSec, 42);
  assert.equal(meta.width, 1280);
  assert.equal(meta.height, 720);
  assert.equal(probeMock.files.size, 0);
});

test('LogRingBuffer caps entries at 200 lines and ObjectUrlRegistry revokes deterministically', () => {
  const buf = new LogRingBuffer(LOG_BUFFER_LIMIT);
  for (let i = 1; i <= 250; i++) {
    buf.push(`line ${i}`);
  }
  const snap = buf.snapshot();
  assert.equal(snap.length, 200);
  assert.equal(snap[0], 'line 51');
  assert.equal(snap[199], 'line 250');

  let seq = 0;
  const revoked: string[] = [];
  const registry = new ObjectUrlRegistry(
    () => `blob:test-${++seq}`,
    (u) => revoked.push(u)
  );
  const u1 = registry.create(new Blob(['a']));
  const u2 = registry.create(new Blob(['b']));
  assert.equal(registry.count, 2);
  registry.revoke(u1);
  assert.equal(registry.count, 1);
  registry.revokeAll();
  assert.equal(registry.count, 0);
  assert.deepEqual(revoked, [u1, u2]);
});

test('WebCodecs pure plan helpers map codecs, compute even scaled dimensions, and evaluate eligibility', () => {
  assert.equal(mapFamilyToWebCodecsVideoCodec('h264'), 'avc');
  assert.equal(mapFamilyToWebCodecsVideoCodec('h265'), 'hevc');
  assert.equal(mapFamilyToWebCodecsVideoCodec('vp9'), 'vp9');
  assert.equal(mapFamilyToWebCodecsVideoCodec('av1'), 'av1');
  assert.equal(mapFamilyToWebCodecsVideoCodec('mpeg2'), null);

  // Never upscales; downscales preserving aspect ratio with even dimensions
  assert.deepEqual(computeEvenScaledDimensions(1280, 720, 1080), {});
  assert.deepEqual(computeEvenScaledDimensions(1920, 1080, 720), { width: 1280, height: 720 });
  assert.deepEqual(computeEvenScaledDimensions(1920, 1080, 480), { width: 854, height: 480 });
  const oddScaled = computeEvenScaledDimensions(1001, 1001, 480);
  assert.equal((oddScaled.width ?? 0) % 2, 0);
  assert.equal((oddScaled.height ?? 0) % 2, 0);

  const plan1Pass = makePlan('1pass', 'h264');
  const plan2Pass = makePlan('2pass', 'h264');
  const planMpeg2 = makePlan('1pass', 'mpeg2');

  assert.equal(evaluateWebCodecsEligibility(plan1Pass, 'auto', true).eligible, true);
  assert.equal(evaluateWebCodecsEligibility(plan1Pass, 'ffmpeg', true).eligible, false);
  assert.equal(evaluateWebCodecsEligibility(plan1Pass, 'auto', false).eligible, false);
  assert.equal(evaluateWebCodecsEligibility(plan2Pass, 'auto', true).eligible, false);
  assert.equal(evaluateWebCodecsEligibility(planMpeg2, 'auto', true).eligible, false);
});

test('Multi-threaded WASM detection and candidate ordering fall back to single-threaded cleanly', () => {
  assert.equal(detectMultiThreadSupport({ crossOriginIsolated: true, hasSharedArrayBuffer: true }), true);
  assert.equal(detectMultiThreadSupport({ crossOriginIsolated: false, hasSharedArrayBuffer: true }), false);
  assert.equal(detectMultiThreadSupport({ crossOriginIsolated: true, hasSharedArrayBuffer: false }), false);

  assert.equal(getOptimalWasmThreads(1), 2);
  assert.equal(getOptimalWasmThreads(2), 2);
  assert.equal(getOptimalWasmThreads(4), 4);
  assert.equal(getOptimalWasmThreads(16), 4);

  const mtCandidates = buildWasmLoadCandidates(true);
  assert.equal(mtCandidates[0].threadMode, 'multi-thread');
  assert.ok(mtCandidates[0].baseUrl.includes('@ffmpeg/core-mt@'));
  assert.equal(mtCandidates[mtCandidates.length - 1].threadMode, 'single-thread');
  assert.ok(mtCandidates[mtCandidates.length - 1].baseUrl.includes('@ffmpeg/core@'));

  const stCandidates = buildWasmLoadCandidates(false);
  assert.ok(stCandidates.every((c) => c.threadMode === 'single-thread'));
});

test('CompressionController runs WebCodecs fast path without loading WASM and falls back cleanly on error', async () => {
  // 1. WebCodecs happy path: zero FFmpeg.wasm exec calls
  const wasmMock = createMockEngine({ outputSize: 5 * BYTES_PER_MIB, threadMode: 'multi-thread' });
  let wcCancelCount = 0;
  const happyWcRunner: WebCodecsRunner = {
    isAvailable: () => true,
    cancel: () => {
      wcCancelCount += 1;
    },
    async run({ onProgress, onLog }) {
      onLog?.('[WebCodecs] GPU hardware encoder ready');
      onProgress?.(50, 'Hardware GPU encoding (WebCodecs)...');
      onProgress?.(100, 'Hardware GPU encoding (WebCodecs)...');
      return {
        blob: new Blob([new Uint8Array(2 * BYTES_PER_MIB)], { type: 'video/mp4' }),
        accelerationMode: 'webcodecs-gpu',
        usedAudioCodec: 'aac',
      };
    },
  };

  const controller = new CompressionController(wasmMock.engine, LOG_BUFFER_LIMIT, happyWcRunner);
  const wcRes = await controller.run({
    file: makeFile(),
    plan: makePlan('1pass', 'h264'),
    engineMode: 'auto',
  });
  assert.equal(wcRes.engineUsed, 'webcodecs-gpu');
  assert.equal(wcRes.outputBytes, 2 * BYTES_PER_MIB);
  assert.equal(wasmMock.execCalls.length, 0);
  assert.equal(wasmMock.engine.isLoaded(), false);

  // 2. WebCodecs fallback triggers FFmpeg.wasm seamlessly inside same job
  const fallbackWcRunner: WebCodecsRunner = {
    isAvailable: () => true,
    cancel: () => {},
    async run() {
      throw new WebCodecsFallbackError('Browser lacks AAC encoder');
    },
  };
  const fallbackController = new CompressionController(
    wasmMock.engine,
    LOG_BUFFER_LIMIT,
    fallbackWcRunner
  );
  const fbRes = await fallbackController.run({
    file: makeFile(),
    plan: makePlan('1pass', 'h264'),
    engineMode: 'auto',
  });
  assert.equal(fbRes.engineUsed, 'ffmpeg-mt');
  assert.equal(wasmMock.execCalls.length, 1);
  assert.ok(fbRes.logs.some((l) => l.includes('Falling back to FFmpeg.wasm')));
  assert.equal(wasmMock.files.size, 0);

  // 3. Cancel during WebCodecs throws JOB_CANCELLED and calls runner.cancel()
  let rejectPending: ((err: Error) => void) | null = null;
  const cancelWcRunner: WebCodecsRunner = {
    isAvailable: () => true,
    cancel: () => {
      wcCancelCount += 1;
      rejectPending?.(new WebCodecsCancelledError());
    },
    run() {
      return new Promise((_, reject) => {
        rejectPending = reject;
      });
    },
  };
  const cancelController = new CompressionController(
    wasmMock.engine,
    LOG_BUFFER_LIMIT,
    cancelWcRunner
  );
  const jobPromise = cancelController.run({
    file: makeFile(),
    plan: makePlan('1pass', 'h264'),
    engineMode: 'webcodecs',
  });
  await new Promise((r) => setTimeout(r, 10));
  cancelController.cancel();
  assert.equal(wcCancelCount, 1);
  await assert.rejects(
    jobPromise,
    (err: unknown) => err instanceof TranscoderError && err.code === 'JOB_CANCELLED'
  );
  assert.equal(cancelController.running, false);
});

test('CompressionController falls back to WebCodecs when codec is missing in FFmpeg.wasm without looping', async () => {
  // Pure helper checks
  const av1TwoPass = makePlan('2pass', 'av1');
  const mpeg2Plan = makePlan('1pass', 'mpeg2');
  assert.equal(canFallbackToWebCodecsForMissingFfmpegCodec(av1TwoPass, true, false), true);
  assert.equal(canFallbackToWebCodecsForMissingFfmpegCodec(av1TwoPass, false, false), false);
  assert.equal(canFallbackToWebCodecsForMissingFfmpegCodec(av1TwoPass, true, true), false);
  assert.equal(canFallbackToWebCodecsForMissingFfmpegCodec(mpeg2Plan, true, false), false);

  // 1. FFmpeg.wasm lacks AV1 in 2-pass mode -> automatically switches to WebCodecs (1-pass ABR)
  const wasmNoAv1 = createMockEngine({ encoders: ['libx264', 'libvpx-vp9'] });
  let capturedPassMode: string | null = null;
  let wcCalls = 0;
  const av1WcRunner: WebCodecsRunner = {
    isAvailable: () => true,
    cancel: () => {},
    async run({ plan, onProgress, onLog }) {
      wcCalls += 1;
      capturedPassMode = plan.passMode;
      onLog?.('[WebCodecs] Encoding AV1 natively');
      onProgress?.(100, 'Native WebCodecs encoding...');
      return {
        blob: new Blob([new Uint8Array(2 * BYTES_PER_MIB)], { type: plan.codec.mimeType }),
        accelerationMode: 'webcodecs-native',
        usedAudioCodec: 'opus',
      };
    },
  };

  const controller = new CompressionController(wasmNoAv1.engine, LOG_BUFFER_LIMIT, av1WcRunner);
  const res = await controller.run({
    file: makeFile(),
    plan: av1TwoPass,
    engineMode: 'auto',
  });
  assert.equal(wcCalls, 1);
  assert.equal(capturedPassMode, '1pass');
  assert.equal(res.engineUsed, 'webcodecs-native');
  assert.equal(wasmNoAv1.execCalls.length, 0);
  assert.equal(wasmNoAv1.files.size, 0);
  assert.ok(res.logs.some((l) => l.includes('not available in FFmpeg.wasm. Switching to WebCodecs')));

  // 2. Explicit FFmpeg.wasm mode with missing H.265 encoder also switches to WebCodecs
  const wasmNoHevc = createMockEngine({ encoders: ['libx264', 'libvpx-vp9'] });
  wcCalls = 0;
  const hevcController = new CompressionController(wasmNoHevc.engine, LOG_BUFFER_LIMIT, av1WcRunner);
  const hevcRes = await hevcController.run({
    file: makeFile(),
    plan: makePlan('1pass', 'h265'),
    engineMode: 'ffmpeg',
  });
  assert.equal(wcCalls, 1);
  assert.equal(hevcRes.engineUsed, 'webcodecs-native');
  assert.equal(wasmNoHevc.execCalls.length, 0);

  // 3. When FFmpeg.wasm lacks the codec AND WebCodecs fallback fails -> CODEC_UNAVAILABLE_IN_BROWSER with suggestions
  const failingWcRunner: WebCodecsRunner = {
    isAvailable: () => true,
    cancel: () => {},
    async run() {
      wcCalls += 1;
      throw new WebCodecsFallbackError('Browser cannot encode av1');
    },
  };
  wcCalls = 0;
  const bothFailController = new CompressionController(
    wasmNoAv1.engine,
    LOG_BUFFER_LIMIT,
    failingWcRunner
  );
  await assert.rejects(
    bothFailController.run({
      file: makeFile(),
      plan: av1TwoPass,
      engineMode: 'auto',
    }),
    (err: unknown) =>
      err instanceof TranscoderError &&
      err.code === 'CODEC_UNAVAILABLE_IN_BROWSER' &&
      err.message.includes('WebCodecs fallback failed') &&
      Boolean(err.suggestions && err.suggestions.length > 0)
  );
  assert.equal(wcCalls, 1);

  // 4. When WebCodecs was ALREADY tried in Step 0 and failed, then FFmpeg.wasm also lacks codec -> do NOT retry WebCodecs
  wcCalls = 0;
  const noLoopController = new CompressionController(
    wasmNoAv1.engine,
    LOG_BUFFER_LIMIT,
    failingWcRunner
  );
  await assert.rejects(
    noLoopController.run({
      file: makeFile(),
      plan: makePlan('1pass', 'av1'),
      engineMode: 'auto',
    }),
    (err: unknown) =>
      err instanceof TranscoderError && err.code === 'CODEC_UNAVAILABLE_IN_BROWSER'
  );
  assert.equal(wcCalls, 1);
});


