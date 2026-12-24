import {
  CompressionPlan,
  MIN_VIDEO_BITRATE_KBPS,
  buildFfmpegArgs,
  formatTargetLabel,
  parseFfmpegEncoders,
  resolveBrowserCodec,
  sanitizeOutputFilename,
} from './compression-plan';
import {
  EngineMode,
  ExecutedEngine,
  canFallbackToWebCodecsForMissingFfmpegCodec,
  evaluateWebCodecsEligibility,
} from './webcodecs-plan';
import {
  WebCodecsCancelledError,
  WebCodecsFallbackError,
  WebCodecsRunner,
} from './webcodecs-engine';

export const WARN_INPUT_FILE_BYTES = 300 * 1024 * 1024; // 300 MiB warning
export const MAX_INPUT_FILE_BYTES = 1024 * 1024 * 1024; // 1 GiB MEMFS safety limit
export const LOG_BUFFER_LIMIT = 200;

export const FFMPEG_CORE_VERSION = '0.13.0';
export const FFMPEG_CORE_ST_CDN_BASES = [
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`,
  `https://unpkg.com/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`,
];
export const FFMPEG_CORE_MT_CDN_BASES = [
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@${FFMPEG_CORE_VERSION}/dist/esm`,
  `https://unpkg.com/@ffmpeg/core-mt@${FFMPEG_CORE_VERSION}/dist/esm`,
];
export const FFMPEG_CORE_CDN_BASES = FFMPEG_CORE_ST_CDN_BASES;

export type WasmThreadMode = 'single-thread' | 'multi-thread';

export interface WasmLoadCandidate {
  baseUrl: string;
  threadMode: WasmThreadMode;
}

/**
 * Checks whether multi-threaded WebAssembly (SharedArrayBuffer + crossOriginIsolated) is available.
 */
export function detectMultiThreadSupport(env?: {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
}): boolean {
  const isolated =
    env?.crossOriginIsolated ??
    (typeof globalThis !== 'undefined' &&
      Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated));
  const hasSab = env?.hasSharedArrayBuffer ?? typeof SharedArrayBuffer !== 'undefined';
  return isolated && hasSab;
}

/**
 * Caps FFmpeg.wasm pthreads to [2, 4] to match @ffmpeg/core-mt's thread pool safely.
 */
export function getOptimalWasmThreads(hardwareConcurrency?: number): number {
  const raw =
    hardwareConcurrency ??
    (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4);
  if (!Number.isFinite(raw) || raw <= 1) return 2;
  return Math.max(2, Math.min(Math.floor(raw), 4));
}

/**
 * Orders CDN candidates: multi-threaded core first with automatic single-threaded fallback
 * when crossOriginIsolated is enabled; single-threaded only when SharedArrayBuffer is unavailable.
 */
export function buildWasmLoadCandidates(multiThreadSupported: boolean): WasmLoadCandidate[] {
  const stCandidates: WasmLoadCandidate[] = FFMPEG_CORE_ST_CDN_BASES.map((baseUrl) => ({
    baseUrl,
    threadMode: 'single-thread',
  }));
  if (!multiThreadSupported) {
    return stCandidates;
  }
  const mtCandidates: WasmLoadCandidate[] = FFMPEG_CORE_MT_CDN_BASES.map((baseUrl) => ({
    baseUrl,
    threadMode: 'multi-thread',
  }));
  return [...mtCandidates, ...stCandidates];
}

export type TranscoderErrorCode =
  | 'JOB_ALREADY_RUNNING'
  | 'JOB_CANCELLED'
  | 'FILE_TOO_LARGE_MEMFS'
  | 'CODEC_UNAVAILABLE_IN_BROWSER'
  | 'ENGINE_LOAD_FAILED'
  | 'CORRUPT_OR_UNSUPPORTED_INPUT'
  | 'ENCODING_FAILED'
  | 'INVALID_PLAN';

export class TranscoderError extends Error {
  readonly code: TranscoderErrorCode;
  readonly suggestions?: string[];

  constructor(code: TranscoderErrorCode, message: string, options?: { suggestions?: string[]; cause?: unknown }) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'TranscoderError';
    this.code = code;
    this.suggestions = options?.suggestions;
  }
}

export type CompressionPhase =
  | 'idle'
  | 'loading_engine'
  | 'preparing'
  | 'pass1'
  | 'pass2'
  | 'encoding'
  | 'finalizing'
  | 'done'
  | 'cancelled'
  | 'error';

export interface CompressionProgress {
  jobId: number;
  phase: CompressionPhase;
  /** Normalized progress from 0 to 100 */
  percent: number;
  /** Elapsed milliseconds since job started */
  elapsedMs: number;
  /** Estimated remaining milliseconds, null when not yet measurable */
  etaMs: number | null;
  /** Optional status detail (e.g. WASM download progress) */
  detail?: string;
}

export interface CompressionResult {
  jobId: number;
  blob: Blob;
  filename: string;
  mimeType: string;
  inputBytes: number;
  outputBytes: number;
  targetBytes: number;
  withinTarget: boolean;
  /** outputBytes - targetBytes (negative means under target, positive means overshoot) */
  deltaBytes: number;
  /** inputBytes / outputBytes */
  compressionRatio: number;
  /** (1 - outputBytes / inputBytes) * 100 */
  reductionPercent: number;
  elapsedMs: number;
  usedVideoBitrateKbps: number;
  wasmEncoder: string;
  engineUsed: ExecutedEngine;
  logs: string[];
}

export interface VideoMetadata {
  name: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  source: 'native' | 'ffmpeg';
  largeFileWarning: boolean;
}

export interface EngineProgressEvent {
  progress: number;
  time?: number;
}

export interface EngineLogEvent {
  type: string;
  message: string;
}

export interface EngineFsEntry {
  name: string;
  isDir: boolean;
}

export interface TranscoderEngine {
  isLoaded(): boolean;
  getThreadMode?(): WasmThreadMode;
  load(onDownloadProgress?: (percent: number, detail: string) => void): Promise<void>;
  getAvailableEncoders(): Promise<string[]>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  exec(args: string[]): Promise<number>;
  readFile(path: string): Promise<Uint8Array>;
  deleteFile(path: string): Promise<void>;
  listDir(path: string): Promise<EngineFsEntry[]>;
  terminate(): void;
  onProgress(handler: (event: EngineProgressEvent) => void): () => void;
  onLog(handler: (event: EngineLogEvent) => void): () => void;
}

/**
 * Bounded FIFO ring buffer keeping only the most recent `limit` lines.
 */
export class LogRingBuffer {
  private readonly limit: number;
  private lines: string[] = [];

  constructor(limit = LOG_BUFFER_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  push(line: string): void {
    const trimmed = line.replace(/\r?\n$/, '');
    if (!trimmed) return;
    if (this.lines.length >= this.limit) {
      this.lines.shift();
    }
    this.lines.push(trimmed);
  }

  clear(): void {
    this.lines = [];
  }

  snapshot(): string[] {
    return [...this.lines];
  }

  get size(): number {
    return this.lines.length;
  }
}

/**
 * Tracks created Blob/Object URLs so every allocated URL is deterministically revoked
 * on replacement, reset, or beforeunload.
 */
export class ObjectUrlRegistry {
  private readonly urls = new Set<string>();
  private readonly createFn: (obj: Blob | MediaSource) => string;
  private readonly revokeFn: (url: string) => void;

  constructor(
    createFn: (obj: Blob | MediaSource) => string = (obj) => URL.createObjectURL(obj),
    revokeFn: (url: string) => void = (url) => URL.revokeObjectURL(url)
  ) {
    this.createFn = createFn;
    this.revokeFn = revokeFn;
  }

  create(obj: Blob | MediaSource): string {
    const url = this.createFn(obj);
    this.urls.add(url);
    return url;
  }

  track(url: string): string {
    this.urls.add(url);
    return url;
  }

  revoke(url: string | null | undefined): void {
    if (!url) return;
    if (this.urls.has(url)) {
      this.urls.delete(url);
    }
    try {
      this.revokeFn(url);
    } catch {
      // Ignore already-revoked URLs
    }
  }

  revokeAll(): void {
    for (const url of this.urls) {
      try {
        this.revokeFn(url);
      } catch {
        // Ignore already-revoked URLs
      }
    }
    this.urls.clear();
  }

  get count(): number {
    return this.urls.size;
  }
}

/**
 * Parses duration (seconds) and first video stream dimensions from FFmpeg stderr logs.
 */
export function parseFfmpegProbeLogs(lines: string[]): { durationSec: number; width: number; height: number } {
  let durationSec = 0;
  let width = 0;
  let height = 0;

  for (const line of lines) {
    if (!durationSec) {
      const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
      if (durMatch) {
        const h = Number(durMatch[1]);
        const m = Number(durMatch[2]);
        const s = Number(durMatch[3]);
        if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
          durationSec = h * 3600 + m * 60 + s;
        }
      }
    }
    if (!width || !height) {
      const videoMatch = /Stream\s+#.*Video:.*?(\d{2,5})x(\d{2,5})(?:[\s,\]])/.exec(line);
      if (videoMatch) {
        const w = Number(videoMatch[1]);
        const h = Number(videoMatch[2]);
        if (w >= 16 && h >= 16) {
          width = w;
          height = h;
        }
      }
    }
  }

  return { durationSec, width, height };
}

/**
 * Fast local video metadata probe via temporary `<video preload="metadata">` (zero WASM load).
 * Falls back to FFmpeg.wasm only if the browser cannot natively decode the container (e.g. `.mkv`).
 */
export async function probeLocalVideo(
  file: File,
  engine?: TranscoderEngine
): Promise<VideoMetadata> {
  if (file.size > MAX_INPUT_FILE_BYTES) {
    throw new TranscoderError(
      'FILE_TOO_LARGE_MEMFS',
      `File is too large (${(file.size / (1024 * 1024)).toFixed(0)} MiB). Browser in-memory limit (MEMFS) is 1024 MiB (1 GiB).`
    );
  }

  const largeFileWarning = file.size > WARN_INPUT_FILE_BYTES;

  // 1. Fast native probe without loading WASM
  const nativeMeta = await new Promise<{ durationSec: number; width: number; height: number } | null>(
    (resolve) => {
      if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
        resolve(null);
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      let settled = false;

      const finish = (meta: { durationSec: number; width: number; height: number } | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(objectUrl);
        resolve(meta);
      };

      const timer = window.setTimeout(() => finish(null), 5000);

      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;

      video.onloadedmetadata = () => {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (dur > 0) {
          finish({ durationSec: dur, width: w, height: h });
        } else {
          finish(null);
        }
      };

      video.onerror = () => finish(null);
      video.src = objectUrl;
    }
  );

  if (nativeMeta) {
    return {
      name: file.name,
      sizeBytes: file.size,
      durationSec: nativeMeta.durationSec,
      width: nativeMeta.width,
      height: nativeMeta.height,
      source: 'native',
      largeFileWarning,
    };
  }

  // 2. Fallback via FFmpeg.wasm for containers unsupported by <video> (e.g. .mkv, .avi)
  if (!engine) {
    throw new TranscoderError(
      'CORRUPT_OR_UNSUPPORTED_INPUT',
      'The browser could not read metadata from this file natively. Try MP4, WebM, or MOV, or probe via FFmpeg.'
    );
  }

  const probeInputName = `probe_input_${Date.now()}${safeInputExtension(file.name)}`;
  const logs: string[] = [];
  const offLog = engine.onLog(({ message }) => logs.push(message));
  let loaded = false;

  try {
    if (!engine.isLoaded()) {
      await engine.load();
    }
    loaded = true;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await engine.writeFile(probeInputName, bytes);
    // `-i <file>` with no output prints stream info & duration to stderr and exits non-zero (expected).
    await engine.exec(['-hide_banner', '-i', probeInputName]);
    const parsed = parseFfmpegProbeLogs(logs);
    if (parsed.durationSec <= 0) {
      throw new TranscoderError(
        'CORRUPT_OR_UNSUPPORTED_INPUT',
        'Could not determine video duration. The file may be corrupted or contain no video stream.'
      );
    }
    return {
      name: file.name,
      sizeBytes: file.size,
      durationSec: parsed.durationSec,
      width: parsed.width,
      height: parsed.height,
      source: 'ffmpeg',
      largeFileWarning,
    };
  } finally {
    offLog();
    if (loaded) {
      try {
        await engine.deleteFile(probeInputName);
      } catch {
        // Ignore cleanup failures
      }
    }
  }
}

function safeInputExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return '.bin';
  const ext = filename.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '');
  return ext.length >= 2 && ext.length <= 6 ? ext : '.bin';
}

function getSuggestedAlternatives(availableEncoders: string[], missingEncoder: string): string[] {
  const avail = new Set(availableEncoders.map((e) => e.toLowerCase()));
  const suggestions: string[] = [];
  if (missingEncoder !== 'libx264' && avail.has('libx264')) {
    suggestions.push('H.264 (libx264)');
  }
  if (missingEncoder !== 'libvpx-vp9' && avail.has('libvpx-vp9')) {
    suggestions.push('VP9 (libvpx-vp9)');
  }
  if (missingEncoder !== 'libvpx' && avail.has('libvpx')) {
    suggestions.push('VP8 (libvpx)');
  }
  if (missingEncoder !== 'libx265' && avail.has('libx265')) {
    suggestions.push('H.265 (libx265)');
  }
  if (suggestions.length === 0) {
    suggestions.push('H.264', 'VP9');
  }
  return suggestions;
}

/**
 * Lazy FFmpeg.wasm adapter.
 * Automatically selects multi-threaded @ffmpeg/core-mt when SharedArrayBuffer + crossOriginIsolated
 * are available, and falls back seamlessly to single-threaded @ffmpeg/core in iframes or static hosts.
 * Uses `toBlobURL` from `@ffmpeg/util` for AI Studio iframe and GitHub Pages subpath safety.
 */
export class FFmpegWasmEngine implements TranscoderEngine {
  private ffmpeg: import('@ffmpeg/ffmpeg').FFmpeg | null = null;
  private loaded = false;
  private threadMode: WasmThreadMode = 'single-thread';
  private cachedEncoders: string[] | null = null;
  private loadPromise: Promise<void> | null = null;
  private readonly progressHandlers = new Set<(event: EngineProgressEvent) => void>();
  private readonly logHandlers = new Set<(event: EngineLogEvent) => void>();
  private readonly coreUrls = new ObjectUrlRegistry();

  isLoaded(): boolean {
    return this.loaded && this.ffmpeg !== null;
  }

  getThreadMode(): WasmThreadMode {
    return this.threadMode;
  }

  onProgress(handler: (event: EngineProgressEvent) => void): () => void {
    this.progressHandlers.add(handler);
    return () => {
      this.progressHandlers.delete(handler);
    };
  }

  onLog(handler: (event: EngineLogEvent) => void): () => void {
    this.logHandlers.add(handler);
    return () => {
      this.logHandlers.delete(handler);
    };
  }

  async load(onDownloadProgress?: (percent: number, detail: string) => void): Promise<void> {
    if (this.isLoaded()) return;
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = this.performLoad(onDownloadProgress).finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  private async performLoad(
    onDownloadProgress?: (percent: number, detail: string) => void
  ): Promise<void> {
    let lastError: unknown;

    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
      import('@ffmpeg/ffmpeg'),
      import('@ffmpeg/util'),
    ]);

    const mtSupported = detectMultiThreadSupport();
    const candidates = buildWasmLoadCandidates(mtSupported);
    const threadCount = getOptimalWasmThreads();

    for (const candidate of candidates) {
      let coreBlobUrl: string | null = null;
      let wasmBlobUrl: string | null = null;
      let instance: InstanceType<typeof FFmpeg> | null = null;
      const isMt = candidate.threadMode === 'multi-thread';

      try {
        onDownloadProgress?.(
          10,
          isMt
            ? `Downloading multi-threaded FFmpeg core (${threadCount} threads)...`
            : 'Downloading FFmpeg core script...'
        );
        coreBlobUrl = this.coreUrls.track(
          await toBlobURL(`${candidate.baseUrl}/ffmpeg-core.js`, 'text/javascript', false)
        );

        onDownloadProgress?.(
          35,
          isMt
            ? 'Downloading multi-threaded WebAssembly engine (~33 MB)...'
            : 'Downloading WebAssembly engine (~30 MB)...'
        );
        wasmBlobUrl = this.coreUrls.track(
          await toBlobURL(`${candidate.baseUrl}/ffmpeg-core.wasm`, 'application/wasm', false)
        );

        onDownloadProgress?.(90, 'Initializing Web Worker...');
        instance = new FFmpeg();
        instance.on('progress', (event) => {
          this.progressHandlers.forEach((h) => h({ progress: event.progress, time: event.time }));
        });
        instance.on('log', (event) => {
          this.logHandlers.forEach((h) => h({ type: event.type, message: event.message }));
        });

        await instance.load(
          isMt
            ? {
                coreURL: coreBlobUrl,
                wasmURL: wasmBlobUrl,
                threads: threadCount,
              }
            : {
                coreURL: coreBlobUrl,
                wasmURL: wasmBlobUrl,
              }
        );

        // Core & WASM blob URLs are kept tracked and deterministically revoked in terminate().
        this.ffmpeg = instance;
        this.loaded = true;
        this.threadMode = candidate.threadMode;
        this.cachedEncoders = null;
        const readyMsg = isMt
          ? `[FFmpeg.wasm] Loaded multi-threaded core (${threadCount} threads)`
          : `[FFmpeg.wasm] Loaded single-threaded core (crossOriginIsolated=${mtSupported})`;
        this.logHandlers.forEach((h) => h({ type: 'stderr', message: readyMsg }));
        onDownloadProgress?.(100, isMt ? `Engine ready (${threadCount} threads)` : 'Engine ready');
        return;
      } catch (err) {
        lastError = err;
        try {
          instance?.terminate();
        } catch {
          // Ignore terminate error
        }
        if (coreBlobUrl) this.coreUrls.revoke(coreBlobUrl);
        if (wasmBlobUrl) this.coreUrls.revoke(wasmBlobUrl);
      }
    }

    throw new TranscoderError(
      'ENGINE_LOAD_FAILED',
      'Failed to load local FFmpeg.wasm engine from CDN. Check your internet connection and try again.',
      { cause: lastError }
    );
  }

  async getAvailableEncoders(): Promise<string[]> {
    if (this.cachedEncoders) return this.cachedEncoders;
    if (!this.ffmpeg) {
      throw new TranscoderError('ENGINE_LOAD_FAILED', 'FFmpeg.wasm is not loaded yet.');
    }

    const lines: string[] = [];
    const off = this.onLog(({ message }) => lines.push(message));
    try {
      await this.ffmpeg.exec(['-hide_banner', '-encoders']);
    } finally {
      off();
    }

    const parsed = parseFfmpegEncoders(lines);
    this.cachedEncoders = parsed;
    return parsed;
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    if (!this.ffmpeg) throw new TranscoderError('ENGINE_LOAD_FAILED', 'FFmpeg.wasm is not loaded yet.');
    await this.ffmpeg.writeFile(path, data);
  }

  async exec(args: string[]): Promise<number> {
    if (!this.ffmpeg) throw new TranscoderError('ENGINE_LOAD_FAILED', 'FFmpeg.wasm is not loaded yet.');
    return await this.ffmpeg.exec(args);
  }

  async readFile(path: string): Promise<Uint8Array> {
    if (!this.ffmpeg) throw new TranscoderError('ENGINE_LOAD_FAILED', 'FFmpeg.wasm is not loaded yet.');
    const data = await this.ffmpeg.readFile(path);
    if (typeof data === 'string') {
      return new TextEncoder().encode(data);
    }
    return data;
  }

  async deleteFile(path: string): Promise<void> {
    if (!this.ffmpeg) return;
    await this.ffmpeg.deleteFile(path);
  }

  async listDir(path: string): Promise<EngineFsEntry[]> {
    if (!this.ffmpeg) return [];
    const entries = await this.ffmpeg.listDir(path);
    return entries.map((e) => ({ name: e.name, isDir: e.isDir }));
  }

  terminate(): void {
    const instance = this.ffmpeg;
    this.ffmpeg = null;
    this.loaded = false;
    this.cachedEncoders = null;
    this.loadPromise = null;
    this.coreUrls.revokeAll();
    if (instance) {
      try {
        instance.terminate();
      } catch {
        // Ignore termination error
      }
    }
  }
}

export interface RunCompressionOptions {
  file: File;
  plan: CompressionPlan;
  engineMode?: EngineMode;
  onProgress?: (progress: CompressionProgress) => void;
  onLog?: (lines: string[]) => void;
}

/**
 * Coordinates single-flight compression jobs with monotonic jobId isolation,
 * hybrid WebCodecs GPU + FFmpeg.wasm execution, normalized 1-pass / 2-pass progress,
 * bounded log ring buffer, deterministic virtual-FS cleanup, and safe cancellation.
 */
export class CompressionController {
  private readonly engine: TranscoderEngine;
  private readonly webCodecsRunner?: WebCodecsRunner;
  private readonly logBuffer: LogRingBuffer;
  private activeJobId = 0;
  private isRunning = false;
  private cancelledJobId: number | null = null;

  constructor(
    engine: TranscoderEngine,
    logLimit = LOG_BUFFER_LIMIT,
    webCodecsRunner?: WebCodecsRunner
  ) {
    this.engine = engine;
    this.logBuffer = new LogRingBuffer(logLimit);
    this.webCodecsRunner = webCodecsRunner;
  }

  get running(): boolean {
    return this.isRunning;
  }

  get currentJobId(): number {
    return this.activeJobId;
  }

  getLogs(): string[] {
    return this.logBuffer.snapshot();
  }

  private isStale(jobId: number): boolean {
    return jobId !== this.activeJobId || this.cancelledJobId === jobId;
  }

  cancel(): void {
    if (!this.isRunning) return;
    const jobToCancel = this.activeJobId;
    this.cancelledJobId = jobToCancel;
    this.activeJobId += 1;
    this.isRunning = false;
    this.webCodecsRunner?.cancel();
    this.engine.terminate();
  }

  async run(options: RunCompressionOptions): Promise<CompressionResult> {
    if (this.isRunning) {
      throw new TranscoderError(
        'JOB_ALREADY_RUNNING',
        'Another compression job is already running. Wait for it to finish or cancel it first.'
      );
    }

    const { file, plan, onProgress, onLog } = options;

    if (file.size > MAX_INPUT_FILE_BYTES) {
      throw new TranscoderError(
        'FILE_TOO_LARGE_MEMFS',
        `File is too large (${(file.size / (1024 * 1024)).toFixed(0)} MiB). Browser in-memory limit is 1024 MiB (1 GiB).`
      );
    }

    if (plan.status === 'error' || plan.videoBitrateKbps < MIN_VIDEO_BITRATE_KBPS) {
      throw new TranscoderError(
        'INVALID_PLAN',
        plan.message ?? `Calculated video bitrate must be at least ${MIN_VIDEO_BITRATE_KBPS} kbps.`
      );
    }

    const jobId = ++this.activeJobId;
    this.cancelledJobId = null;
    this.isRunning = true;
    this.logBuffer.clear();

    const startedAt = Date.now();
    let currentPhase: CompressionPhase = 'loading_engine';
    let lastLogEmit = 0;

    const emitProgress = (phase: CompressionPhase, rawPercent: number, detail?: string) => {
      if (this.isStale(jobId)) return;
      currentPhase = phase;
      const percent = Math.max(0, Math.min(100, rawPercent));
      const elapsedMs = Date.now() - startedAt;
      let etaMs: number | null = null;
      if (
        (phase === 'pass1' || phase === 'pass2' || phase === 'encoding') &&
        percent >= 2 &&
        percent < 100 &&
        elapsedMs >= 400
      ) {
        const remainingRatio = (100 - percent) / percent;
        etaMs = Math.max(0, Math.round(elapsedMs * remainingRatio));
      }
      onProgress?.({ jobId, phase, percent, elapsedMs, etaMs, detail });
    };

    const emitLogs = (force = false) => {
      if (this.isStale(jobId)) return;
      const now = Date.now();
      if (force || now - lastLogEmit >= 120) {
        lastLogEmit = now;
        onLog?.(this.logBuffer.snapshot());
      }
    };

    const inputPath = `in_${jobId}${safeInputExtension(file.name)}`;
    const passLogPrefix = `ffmpeg2pass-${jobId}`;
    let outputPath = `out_${jobId}.${plan.codec.containerExt}`;
    let activePlan = plan;
    let workerTerminated = false;

    const offLog = this.engine.onLog(({ message }) => {
      if (this.isStale(jobId)) return;
      this.logBuffer.push(message);
      emitLogs(false);
    });

    const offProgress = this.engine.onProgress(({ progress }) => {
      if (this.isStale(jobId)) return;
      const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
      if (currentPhase === 'pass1') {
        emitProgress('pass1', clamped * 50);
      } else if (currentPhase === 'pass2') {
        emitProgress('pass2', 50 + clamped * 50);
      } else if (currentPhase === 'encoding') {
        emitProgress('encoding', clamped * 100);
      }
    });

    const engineMode: EngineMode = options.engineMode ?? 'auto';
    let usedWasmVirtualFs = false;
    let webCodecsAttempted = false;

    const runWebCodecsPlan = async (
      planForWebCodecs: CompressionPlan,
      startDetail: string
    ): Promise<CompressionResult> => {
      if (!this.webCodecsRunner) {
        throw new WebCodecsFallbackError('WebCodecs runner is not configured.');
      }
      emitProgress('encoding', 0, startDetail);
      const wcOutput = await this.webCodecsRunner.run({
        jobId,
        file,
        plan: planForWebCodecs,
        onProgress: (pct, detail) => {
          if (this.isStale(jobId)) return;
          emitProgress('encoding', pct, detail);
        },
        onLog: (line) => {
          if (this.isStale(jobId)) return;
          this.logBuffer.push(line);
          emitLogs(false);
        },
      });

      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
      }

      const outputBytes = wcOutput.blob.size;
      const targetBytes = planForWebCodecs.targetSizeBytes;
      const withinTarget = outputBytes <= targetBytes;
      const deltaBytes = outputBytes - targetBytes;
      const compressionRatio = outputBytes > 0 ? file.size / outputBytes : 0;
      const reductionPercent = file.size > 0 ? ((file.size - outputBytes) / file.size) * 100 : 0;
      const filename = sanitizeOutputFilename(
        file.name,
        formatTargetLabel(targetBytes),
        planForWebCodecs.codec.family,
        planForWebCodecs.codec.containerExt
      );

      emitLogs(true);
      emitProgress('done', 100, 'Complete');

      return {
        jobId,
        blob: wcOutput.blob,
        filename,
        mimeType: planForWebCodecs.codec.mimeType,
        inputBytes: file.size,
        outputBytes,
        targetBytes,
        withinTarget,
        deltaBytes,
        compressionRatio,
        reductionPercent,
        elapsedMs: Date.now() - startedAt,
        usedVideoBitrateKbps: planForWebCodecs.videoBitrateKbps,
        wasmEncoder: planForWebCodecs.codec.wasmEncoder,
        engineUsed: wcOutput.accelerationMode,
        logs: this.logBuffer.snapshot(),
      };
    };

    try {
      // 0. Fast path: try hardware-accelerated WebCodecs worker when eligible
      const wcEligibility = evaluateWebCodecsEligibility(
        plan,
        engineMode,
        Boolean(this.webCodecsRunner?.isAvailable())
      );

      if (wcEligibility.eligible && this.webCodecsRunner) {
        webCodecsAttempted = true;
        try {
          return await runWebCodecsPlan(plan, 'Starting WebCodecs hardware encoder...');
        } catch (wcErr) {
          if (wcErr instanceof WebCodecsCancelledError || this.isStale(jobId)) {
            workerTerminated = true;
            throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.', {
              cause: wcErr,
            });
          }
          if (wcErr instanceof WebCodecsFallbackError) {
            this.logBuffer.push(
              `[WebCodecs] ${wcErr.reason} Falling back to FFmpeg.wasm...`
            );
            emitLogs(true);
          } else {
            const msg = wcErr instanceof Error ? wcErr.message : 'WebCodecs unavailable.';
            this.logBuffer.push(`[WebCodecs] ${msg} Falling back to FFmpeg.wasm...`);
            emitLogs(true);
          }
        }
      } else if (this.webCodecsRunner && wcEligibility.reason) {
        this.logBuffer.push(`[Engine] ${wcEligibility.reason}`);
        emitLogs(true);
      }

      // 1. Lazy load WASM engine (auto multi-thread when crossOriginIsolated, else single-thread)
      if (!this.engine.isLoaded()) {
        emitProgress('loading_engine', 0, 'Initializing local WASM engine...');
        await this.engine.load((pct, detail) => {
          if (this.isStale(jobId)) return;
          emitProgress('loading_engine', pct, detail);
        });
      }

      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
      }

      // 2. Verify encoder availability in active WASM build
      emitProgress('preparing', 0, 'Checking codec support in browser...');
      const availableEncoders = await this.engine.getAvailableEncoders();
      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
      }

      // Re-resolve codec with actual runtime encoder list (important for AV1: libaom-av1 vs libsvtav1)
      const resolvedCodec = resolveBrowserCodec(
        plan.codec.originalEncoder || plan.codec.family,
        undefined,
        availableEncoders
      );
      if (resolvedCodec.wasmEncoder !== plan.codec.wasmEncoder || resolvedCodec.containerExt !== plan.codec.containerExt) {
        activePlan = {
          ...plan,
          codec: {
            ...plan.codec,
            wasmEncoder: resolvedCodec.wasmEncoder,
            containerExt: resolvedCodec.containerExt,
            mimeType: resolvedCodec.mimeType,
            audioEncoder: resolvedCodec.audioEncoder,
            supportsMaxrate: resolvedCodec.supportsMaxrate,
            extraOutputArgs: resolvedCodec.extraOutputArgs,
          },
        };
        outputPath = `out_${jobId}.${activePlan.codec.containerExt}`;
      }

      if (
        availableEncoders.length > 0 &&
        !availableEncoders.some((e) => e.toLowerCase() === activePlan.codec.wasmEncoder.toLowerCase())
      ) {
        const suggestions = getSuggestedAlternatives(availableEncoders, activePlan.codec.wasmEncoder);

        // If FFmpeg.wasm lacks this encoder, automatically try WebCodecs before failing.
        if (
          this.webCodecsRunner &&
          canFallbackToWebCodecsForMissingFfmpegCodec(
            activePlan,
            this.webCodecsRunner.isAvailable(),
            webCodecsAttempted
          )
        ) {
          webCodecsAttempted = true;
          const modeNote = activePlan.passMode === '2pass' ? ' (1-pass ABR)' : '';
          this.logBuffer.push(
            `[Engine] Encoder ${activePlan.codec.wasmEncoder} is not available in FFmpeg.wasm. Switching to WebCodecs${modeNote}...`
          );
          emitLogs(true);
          try {
            const wcFallbackPlan: CompressionPlan =
              activePlan.passMode === '2pass'
                ? { ...activePlan, passMode: '1pass' }
                : activePlan;
            return await runWebCodecsPlan(
              wcFallbackPlan,
              `Encoder missing in FFmpeg.wasm. Switching to WebCodecs${modeNote}...`
            );
          } catch (wcErr) {
            if (wcErr instanceof WebCodecsCancelledError || this.isStale(jobId)) {
              workerTerminated = true;
              throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.', {
                cause: wcErr,
              });
            }
            const wcReason =
              wcErr instanceof WebCodecsFallbackError
                ? wcErr.reason
                : wcErr instanceof Error
                ? wcErr.message
                : 'WebCodecs unavailable.';
            this.logBuffer.push(`[WebCodecs] Fallback failed: ${wcReason}`);
            emitLogs(true);
            throw new TranscoderError(
              'CODEC_UNAVAILABLE_IN_BROWSER',
              `Encoder ${activePlan.codec.wasmEncoder} is not available in FFmpeg.wasm, and WebCodecs fallback failed (${wcReason}). Choose an available codec: ${suggestions.join(', ')}.`,
              { suggestions, cause: wcErr }
            );
          }
        }

        throw new TranscoderError(
          'CODEC_UNAVAILABLE_IN_BROWSER',
          `Encoder ${activePlan.codec.wasmEncoder} is not available in this FFmpeg.wasm build. Choose an available codec: ${suggestions.join(', ')}.`,
          { suggestions }
        );
      }

      // 3. Write input bytes to virtual FS
      emitProgress('preparing', 0, 'Copying file into local WASM memory...');
      const inputBytes = new Uint8Array(await file.arrayBuffer());
      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
      }
      await this.engine.writeFile(inputPath, inputBytes);
      usedWasmVirtualFs = true;

      // 4. Build and run FFmpeg command(s)
      const commandSet = buildFfmpegArgs(activePlan, inputPath, outputPath, passLogPrefix);

      if (commandSet.passMode === '2pass' && commandSet.pass1Args && commandSet.pass2Args) {
        emitProgress('pass1', 0, 'Analyzing video (pass 1 of 2)...');
        const exit1 = await this.engine.exec(commandSet.pass1Args);
        if (this.isStale(jobId)) {
          workerTerminated = true;
          throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
        }
        if (exit1 !== 0) {
          throw new TranscoderError(
            'ENCODING_FAILED',
            `Encoding failed during Pass 1/2 (exit code ${exit1}). Check FFmpeg logs below.`
          );
        }

        emitProgress('pass2', 50, 'Encoding to target size (pass 2 of 2)...');
        const exit2 = await this.engine.exec(commandSet.pass2Args);
        if (this.isStale(jobId)) {
          workerTerminated = true;
          throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
        }
        if (exit2 !== 0) {
          throw new TranscoderError(
            'ENCODING_FAILED',
            `Encoding failed during Pass 2/2 (exit code ${exit2}). Check FFmpeg logs below.`
          );
        }
      } else if (commandSet.singlePassArgs) {
        emitProgress('encoding', 0, 'Fast encoding (1-pass ABR)...');
        const exit = await this.engine.exec(commandSet.singlePassArgs);
        if (this.isStale(jobId)) {
          workerTerminated = true;
          throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
        }
        if (exit !== 0) {
          throw new TranscoderError(
            'ENCODING_FAILED',
            `Encoding failed (exit code ${exit}). Check FFmpeg logs below.`
          );
        }
      } else {
        throw new TranscoderError('INVALID_PLAN', 'Failed to generate FFmpeg arguments.');
      }

      // 5. Finalize output blob and target-size check
      emitProgress('finalizing', 99, 'Reading output file...');
      const rawOutput = await this.engine.readFile(outputPath);
      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.');
      }

      // Copy into a dedicated ArrayBuffer slice for Blob typing safety
      const safeBuffer = rawOutput.buffer.slice(
        rawOutput.byteOffset,
        rawOutput.byteOffset + rawOutput.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([safeBuffer], { type: activePlan.codec.mimeType });
      const outputBytes = blob.size;
      const targetBytes = activePlan.targetSizeBytes;
      const withinTarget = outputBytes <= targetBytes;
      const deltaBytes = outputBytes - targetBytes;
      const compressionRatio = outputBytes > 0 ? file.size / outputBytes : 0;
      const reductionPercent = file.size > 0 ? ((file.size - outputBytes) / file.size) * 100 : 0;
      const filename = sanitizeOutputFilename(
        file.name,
        formatTargetLabel(targetBytes),
        activePlan.codec.family,
        activePlan.codec.containerExt
      );

      emitLogs(true);
      emitProgress('done', 100, 'Complete');

      const ffmpegEngineUsed: ExecutedEngine =
        this.engine.getThreadMode?.() === 'multi-thread' ? 'ffmpeg-mt' : 'ffmpeg-st';

      return {
        jobId,
        blob,
        filename,
        mimeType: activePlan.codec.mimeType,
        inputBytes: file.size,
        outputBytes,
        targetBytes,
        withinTarget,
        deltaBytes,
        compressionRatio,
        reductionPercent,
        elapsedMs: Date.now() - startedAt,
        usedVideoBitrateKbps: activePlan.videoBitrateKbps,
        wasmEncoder: activePlan.codec.wasmEncoder,
        engineUsed: ffmpegEngineUsed,
        logs: this.logBuffer.snapshot(),
      };
    } catch (err) {
      emitLogs(true);
      if (this.isStale(jobId)) {
        workerTerminated = true;
        throw new TranscoderError('JOB_CANCELLED', 'Compression cancelled by user.', { cause: err });
      }
      if (err instanceof TranscoderError) {
        throw err;
      }
      throw new TranscoderError(
        'ENCODING_FAILED',
        err instanceof Error ? err.message : 'Unknown local compression error.',
        { cause: err }
      );
    } finally {
      offLog();
      offProgress();

      // Always clean up virtual FS artifacts unless the worker was already terminated by cancel().
      if (usedWasmVirtualFs && !workerTerminated && this.engine.isLoaded()) {
        await this.cleanupVirtualFs(inputPath, outputPath, passLogPrefix);
      }

      if (this.activeJobId === jobId) {
        this.isRunning = false;
      }
    }
  }

  private async cleanupVirtualFs(
    inputPath: string,
    outputPath: string,
    passLogPrefix: string
  ): Promise<void> {
    const deleteSafe = async (path: string) => {
      try {
        await this.engine.deleteFile(path);
      } catch {
        // File might not exist if job failed early
      }
    };

    await deleteSafe(inputPath);
    await deleteSafe(outputPath);

    try {
      const entries = await this.engine.listDir('/');
      for (const entry of entries) {
        if (
          !entry.isDir &&
          (entry.name.startsWith(passLogPrefix) ||
            entry.name.startsWith('ffmpeg2pass-0.log') ||
            entry.name.startsWith('x265_2pass.log'))
        ) {
          await deleteSafe(entry.name);
        }
      }
    } catch {
      // Fallback deletion attempts if listDir is unavailable
      await deleteSafe(`${passLogPrefix}-0.log`);
      await deleteSafe(`${passLogPrefix}-0.log.mbtree`);
      await deleteSafe(`${passLogPrefix}-0.log.cutree`);
      await deleteSafe('ffmpeg2pass-0.log');
      await deleteSafe('ffmpeg2pass-0.log.mbtree');
      await deleteSafe('x265_2pass.log');
      await deleteSafe('x265_2pass.log.cutree');
    }
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.round(bytes)} B`;
}

export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}
