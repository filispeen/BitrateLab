import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  Loader2,
  Play,
  Square,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { BitrateInput, formatDuration } from '../utils/bitrate';
import {
  BYTES_PER_MIB,
  CompressionPlan,
  MaxHeightOption,
  PassMode,
  buildCompressionPlan,
  computeTighterBitrate,
} from '../utils/compression-plan';
import {
  CompressionController,
  CompressionPhase,
  CompressionProgress,
  CompressionResult,
  FFmpegWasmEngine,
  ObjectUrlRegistry,
  TranscoderError,
  VideoMetadata,
  detectMultiThreadSupport,
  formatBytesCompact,
  formatElapsed,
  probeLocalVideo,
} from '../utils/transcoder';
import {
  EngineMode,
  evaluateWebCodecsEligibility,
  formatExecutedEngineLabel,
} from '../utils/webcodecs-plan';
import {
  BrowserWebCodecsRunner,
  hasWebCodecsSupport,
} from '../utils/webcodecs-engine';

interface CompressPanelProps {
  input: BitrateInput;
  targetSizeUnit: 'MB' | 'GB';
  onDetectedDuration: (durationSeconds: number) => void;
  onSelectCodec: (codecId: string) => void;
  onFocusControl: (elementId: string) => void;
  onTargetFileSizeChange: (targetFileSizeMB: number) => void;
  onTargetSizeUnitChange: (unit: 'MB' | 'GB') => void;
}

const TARGET_SIZE_PRESETS_MB = [
  { label: '8 MB', mb: 8 },
  { label: '10 MB', mb: 10 },
  { label: '25 MB', mb: 25 },
  { label: '50 MB', mb: 50 },
  { label: '100 MB', mb: 100 },
];

const COMPRESSOR_CODEC_OPTIONS = [
  { id: 'h264', label: 'H.264' },
  { id: 'h265', label: 'H.265' },
  { id: 'vp9', label: 'VP9' },
  { id: 'av1', label: 'AV1' },
  { id: 'vp8', label: 'VP8' },
];

const MAX_HEIGHT_OPTIONS: { value: MaxHeightOption; label: string }[] = [
  { value: null, label: 'Original' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
];

const PHASE_LABELS: Record<CompressionPhase, string> = {
  idle: 'Idle',
  loading_engine: 'Loading engine',
  preparing: 'Preparing file',
  pass1: 'Pass 1/2',
  pass2: 'Pass 2/2',
  encoding: 'Encoding (1-pass)',
  finalizing: 'Finalizing',
  done: 'Done',
  cancelled: 'Cancelled',
  error: 'Error',
};

export function CompressPanel({
  input,
  targetSizeUnit,
  onDetectedDuration,
  onSelectCodec,
  onFocusControl,
  onTargetFileSizeChange,
  onTargetSizeUnitChange,
}: CompressPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logsPreRef = useRef<HTMLPreElement | null>(null);
  const engineRef = useRef<FFmpegWasmEngine | null>(null);
  const webCodecsRef = useRef<BrowserWebCodecsRunner | null>(null);
  const controllerRef = useRef<CompressionController | null>(null);
  const urlRegistryRef = useRef<ObjectUrlRegistry | null>(null);
  const uiJobSeqRef = useRef(0);
  const probeSeqRef = useRef(0);

  const webCodecsAvailable = useMemo(() => hasWebCodecsSupport(), []);
  const multiThreadAvailable = useMemo(() => detectMultiThreadSupport(), []);

  if (!engineRef.current) {
    engineRef.current = new FFmpegWasmEngine();
  }
  if (!webCodecsRef.current) {
    webCodecsRef.current = new BrowserWebCodecsRunner();
  }
  if (!controllerRef.current) {
    controllerRef.current = new CompressionController(
      engineRef.current,
      undefined,
      webCodecsRef.current
    );
  }
  if (!urlRegistryRef.current) {
    urlRegistryRef.current = new ObjectUrlRegistry();
  }

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [passMode, setPassMode] = useState<PassMode>(() =>
    hasWebCodecsSupport() ? '1pass' : '2pass'
  );
  const [engineMode, setEngineMode] = useState<EngineMode>('auto');
  const [maxHeight, setMaxHeight] = useState<MaxHeightOption>(null);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [overrideVideoBitrateKbps, setOverrideVideoBitrateKbps] = useState<number | null>(null);

  const [isCompressing, setIsCompressing] = useState(false);
  const [progress, setProgress] = useState<CompressionProgress | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; suggestions?: string[] } | null>(null);
  const [result, setResult] = useState<CompressionResult | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);

  // Revoke all created Object URLs and terminate worker on unmount or beforeunload
  useEffect(() => {
    const registry = urlRegistryRef.current!;
    const handleBeforeUnload = () => {
      registry.revokeAll();
      controllerRef.current?.cancel();
      engineRef.current?.terminate();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      registry.revokeAll();
      controllerRef.current?.cancel();
      engineRef.current?.terminate();
    };
  }, []);

  // Reset manual tighter-bitrate override when user changes synced calculator settings
  useEffect(() => {
    setOverrideVideoBitrateKbps(null);
  }, [
    input.targetFileSizeMB,
    input.codecId,
    input.customCodec.ffmpegEncoder,
    input.audioBitrateKbps,
    includeAudio,
    passMode,
    engineMode,
    maxHeight,
  ]);

  // Keep FFmpeg log view pinned to the latest line on every update
  useEffect(() => {
    if (showLogs && logsPreRef.current) {
      logsPreRef.current.scrollTop = logsPreRef.current.scrollHeight;
    }
  }, [logs, showLogs, isCompressing, error, progress?.phase]);

  const effectiveDurationSec = metadata?.durationSec ?? input.durationSeconds;
  const targetSizeBytes = Math.max(0, input.targetFileSizeMB * BYTES_PER_MIB);
  const effectiveIncludeAudio = includeAudio && input.audioBitrateKbps > 0;

  const basePlan = useMemo<CompressionPlan>(
    () =>
      buildCompressionPlan({
        durationSec: effectiveDurationSec,
        targetSizeBytes,
        selectedCodec: input.codecId,
        customEncoder: input.customCodec.ffmpegEncoder,
        audioBitrateKbps: input.audioBitrateKbps,
        includeAudio: effectiveIncludeAudio,
        passMode,
        maxHeight,
        sourceWidth: metadata?.width,
        sourceHeight: metadata?.height,
      }),
    [
      effectiveDurationSec,
      targetSizeBytes,
      input.codecId,
      input.customCodec.ffmpegEncoder,
      input.audioBitrateKbps,
      effectiveIncludeAudio,
      passMode,
      maxHeight,
      metadata?.width,
      metadata?.height,
    ]
  );

  const plan = useMemo<CompressionPlan>(() => {
    if (overrideVideoBitrateKbps === null || basePlan.status === 'error') {
      return basePlan;
    }
    return {
      ...basePlan,
      videoBitrateKbps: overrideVideoBitrateKbps,
      maxrateKbps: Math.round(overrideVideoBitrateKbps * 1.15),
      bufsizeKbps: Math.round(overrideVideoBitrateKbps * 2),
    };
  }, [basePlan, overrideVideoBitrateKbps]);

  const wcEligibility = useMemo(
    () => evaluateWebCodecsEligibility(plan, engineMode, webCodecsAvailable),
    [plan, engineMode, webCodecsAvailable]
  );

  const plannedEngineLabel = wcEligibility.eligible
    ? 'WebCodecs (GPU)'
    : multiThreadAvailable
    ? 'FFmpeg.wasm (multi-thread)'
    : 'FFmpeg.wasm (single-thread)';

  const clearResult = () => {
    if (resultUrl) {
      urlRegistryRef.current?.revoke(resultUrl);
      setResultUrl(null);
    }
    setResult(null);
  };

  const handleResetFile = () => {
    probeSeqRef.current += 1;
    uiJobSeqRef.current += 1;
    if (isCompressing) {
      controllerRef.current?.cancel();
      setIsCompressing(false);
    }
    setIsProbing(false);
    clearResult();
    setSelectedFile(null);
    setMetadata(null);
    setProgress(null);
    setLogs([]);
    setError(null);
    setOverrideVideoBitrateKbps(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    if (isCompressing || isProbing) return;

    const probeSeq = ++probeSeqRef.current;
    clearResult();
    setError(null);
    setProgress(null);
    setLogs([]);
    setOverrideVideoBitrateKbps(null);
    setIsProbing(true);

    try {
      // Fast path: native <video preload="metadata"> without loading WASM.
      // Fallback: only invokes FFmpeg.wasm if native probing cannot decode the container (e.g. .mkv).
      const meta = await probeLocalVideo(file, engineRef.current!);
      if (probeSeq !== probeSeqRef.current) return;
      setSelectedFile(file);
      setMetadata(meta);
      onDetectedDuration(meta.durationSec);
    } catch (err) {
      if (probeSeq !== probeSeqRef.current) return;
      setSelectedFile(null);
      setMetadata(null);
      if (err instanceof TranscoderError) {
        setError({ message: err.message, code: err.code, suggestions: err.suggestions });
      } else {
        setError({
          message: err instanceof Error ? err.message : 'Failed to read the selected file.',
        });
      }
    } finally {
      if (probeSeq === probeSeqRef.current) {
        setIsProbing(false);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const executeCompression = async (planToRun: CompressionPlan) => {
    if (!selectedFile || !controllerRef.current || isCompressing) return;
    if (planToRun.status === 'error') {
      setError({ message: planToRun.message ?? 'Invalid compression settings.' });
      return;
    }

    const uiJobSeq = ++uiJobSeqRef.current;
    const willTryWebCodecs = evaluateWebCodecsEligibility(
      planToRun,
      engineMode,
      webCodecsAvailable
    ).eligible;
    clearResult();
    setError(null);
    setLogs([]);
    setIsCompressing(true);
    setProgress({
      jobId: controllerRef.current.currentJobId + 1,
      phase: willTryWebCodecs
        ? 'encoding'
        : engineRef.current?.isLoaded()
        ? 'preparing'
        : 'loading_engine',
      percent: 0,
      elapsedMs: 0,
      etaMs: null,
      detail: willTryWebCodecs
        ? 'Starting WebCodecs hardware encoder...'
        : engineRef.current?.isLoaded()
        ? 'Preparing job...'
        : multiThreadAvailable
        ? 'Initializing multi-threaded WASM engine...'
        : 'Initializing local WASM engine...',
    });

    try {
      const compressionResult = await controllerRef.current.run({
        file: selectedFile,
        plan: planToRun,
        engineMode,
        onProgress: (ev) => {
          if (uiJobSeq === uiJobSeqRef.current) setProgress(ev);
        },
        onLog: (nextLogs) => {
          if (uiJobSeq === uiJobSeqRef.current) setLogs(nextLogs);
        },
      });

      if (uiJobSeq !== uiJobSeqRef.current) return;
      const nextUrl = urlRegistryRef.current!.create(compressionResult.blob);
      setResultUrl(nextUrl);
      setResult(compressionResult);
      setLogs(compressionResult.logs);
    } catch (err) {
      if (uiJobSeq !== uiJobSeqRef.current) return;
      if (err instanceof TranscoderError) {
        if (err.code === 'JOB_CANCELLED') {
          setProgress((prev) =>
            prev ? { ...prev, phase: 'cancelled', detail: 'Cancelled by user' } : null
          );
          return;
        }
        setError({ message: err.message, code: err.code, suggestions: err.suggestions });
      } else {
        setError({
          message: err instanceof Error ? err.message : 'Local compression failed.',
        });
      }
      setProgress((prev) => (prev ? { ...prev, phase: 'error' } : null));
    } finally {
      if (uiJobSeq === uiJobSeqRef.current) {
        setIsCompressing(false);
      }
    }
  };

  const handleCancel = () => {
    uiJobSeqRef.current += 1;
    controllerRef.current?.cancel();
    setIsCompressing(false);
    setProgress((prev) =>
      prev ? { ...prev, phase: 'cancelled', detail: 'Job cancelled' } : null
    );
  };

  const tighterRetryKbps =
    result && !result.withinTarget
      ? computeTighterBitrate(result.usedVideoBitrateKbps, result.outputBytes, result.targetBytes)
      : null;

  const handleRetryTighter = () => {
    if (!result || result.withinTarget || tighterRetryKbps === null) return;
    setOverrideVideoBitrateKbps(tighterRetryKbps);
    const tighterPlan: CompressionPlan = {
      ...basePlan,
      videoBitrateKbps: tighterRetryKbps,
      maxrateKbps: Math.round(tighterRetryKbps * 1.15),
      bufsizeKbps: Math.round(tighterRetryKbps * 2),
    };
    void executeCompression(tighterPlan);
  };

  const displayedTargetSize =
    targetSizeUnit === 'GB'
      ? Number((input.targetFileSizeMB / 1024).toFixed(3))
      : Number(input.targetFileSizeMB.toFixed(1));

  const handleTargetSizeInput = (raw: string) => {
    const val = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(val)) return;
    onTargetFileSizeChange(targetSizeUnit === 'GB' ? val * 1024 : val);
  };

  const targetDisplay =
    targetSizeUnit === 'GB'
      ? `${(input.targetFileSizeMB / 1024).toFixed(2)} GB`
      : `${input.targetFileSizeMB >= 10 ? Math.round(input.targetFileSizeMB) : input.targetFileSizeMB.toFixed(1)} MB`;

  const canStart = Boolean(selectedFile) && !isProbing && !isCompressing && plan.status !== 'error';

  return (
    <section
      id="video-compressor"
      aria-label="Local video compression to target size"
      className="scroll-mt-16 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800"
    >
      {/* Header */}
      <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Local Video Compressor (Target Size)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Compresses video locally in your browser using WebCodecs (GPU) or FFmpeg.wasm in a Web Worker, synced with BitrateLab settings. Files never leave your device.
          </p>
        </div>

        {selectedFile && (
          <button
            type="button"
            onClick={handleResetFile}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors self-start md:self-auto whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Remove file
          </button>
        )}
      </div>

      {/* Main workspace: File Dropzone / Metadata + Synced Controls */}
      <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] gap-6">
        {/* Left column: File selection, progress, result, alerts */}
        <div className="flex flex-col gap-4 min-w-0">
          {/* Hidden native input */}
          <input
            ref={fileInputRef}
            id="compressor-file-input"
            type="file"
            accept="video/*"
            className="sr-only"
            aria-label="Select video file to compress"
            onChange={(e) => {
              const f = e.target.files?.[0];
              void handleFileSelected(f);
            }}
          />

          {/* Dropzone (when no file selected) or File Metadata Summary */}
          {!selectedFile ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (isProbing || isCompressing) return;
                const f = e.dataTransfer.files?.[0];
                void handleFileSelected(f);
              }}
              className={`flex-1 min-h-[240px] flex flex-col items-center justify-center border-2 border-dashed rounded-xl p-8 text-center transition-colors ${
                isDragging
                  ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                  : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40'
              }`}
            >
              <UploadCloud
                className="w-9 h-9 mx-auto text-slate-400 dark:text-slate-500 mb-3"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Drop a video file here
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                MP4, WebM, MOV, MKV · Uses WebCodecs GPU when available, or lazy-loads FFmpeg.wasm (~30 MB) on demand
              </p>
              <button
                type="button"
                disabled={isProbing}
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#111827]"
              >
                {isProbing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    Reading metadata...
                  </>
                ) : (
                  <>
                    <Film className="w-3.5 h-3.5" aria-hidden="true" />
                    Choose video file
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 shrink-0">
                    <Film className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {metadata?.name ?? selectedFile.name}
                    </p>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                      {formatBytesCompact(selectedFile.size)}
                      {metadata ? (
                        <>
                          {' · '}
                          {formatDuration(metadata.durationSec)} ({metadata.durationSec.toFixed(1)}s)
                          {metadata.width > 0 && metadata.height > 0
                            ? ` · ${metadata.width}x${metadata.height}`
                            : ''}
                        </>
                      ) : null}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isCompressing}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  Replace file
                </button>
              </div>

              {metadata?.largeFileWarning && (
                <p className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  <span className="font-semibold text-amber-700 dark:text-amber-400">Caution: </span>
                  Large input file (&gt; 300 MiB). Copying it into browser memory may take extra RAM and time.
                </p>
              )}
            </div>
          )}

          {/* Error Alert (no window.alert) */}
          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border border-rose-300 dark:border-rose-800/80 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">{error.message}</p>
                  {error.suggestions && error.suggestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-rose-700 dark:text-rose-300">Try:</span>
                      {error.suggestions.map((s) => {
                        const targetCodec = s.toLowerCase().includes('vp9')
                          ? 'vp9'
                          : s.toLowerCase().includes('vp8')
                          ? 'vp8'
                          : s.toLowerCase().includes('h.265')
                          ? 'h265'
                          : 'h264';
                        return (
                          <button
                            key={s}
                            type="button"
                            onClick={() => {
                              onSelectCodec(targetCodec);
                              setError(null);
                            }}
                            className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 font-medium cursor-pointer"
                          >
                            {s}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Plan validation error when bitrate < 50 kbps or duration invalid */}
          {selectedFile && plan.status === 'error' && !error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border border-rose-300 dark:border-rose-800/80 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">{plan.message}</p>
                {plan.advice && <p className="text-rose-700 dark:text-rose-300">{plan.advice}</p>}
              </div>
            </div>
          )}

          {/* Progress UI */}
          {progress && (isCompressing || progress.phase === 'cancelled' || progress.phase === 'done') && (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-2">
                  {isCompressing && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" aria-hidden="true" />
                  )}
                  {PHASE_LABELS[progress.phase]}
                  {progress.detail ? (
                    <span className="font-normal text-slate-500 dark:text-slate-400">
                      · {progress.detail}
                    </span>
                  ) : null}
                </span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {Math.round(progress.percent)}% · {formatElapsed(progress.elapsedMs)}
                  {progress.etaMs !== null && isCompressing
                    ? ` · ~${formatElapsed(progress.etaMs)} left`
                    : ''}
                </span>
              </div>

              <div
                role="progressbar"
                aria-label={PHASE_LABELS[progress.phase]}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress.percent)}
                className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
              >
                <div
                  className={`h-full transition-all duration-150 ${
                    progress.phase === 'cancelled'
                      ? 'bg-slate-400 dark:bg-slate-600'
                      : progress.phase === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-blue-600 dark:bg-blue-500'
                  }`}
                  style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  aria-expanded={showLogs}
                  onClick={() => setShowLogs((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showLogs ? (
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Encoder logs ({logs.length})
                </button>

                {isCompressing && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 hover:bg-rose-100 dark:hover:bg-rose-900/50 rounded-md transition-colors cursor-pointer"
                  >
                    <Square className="w-3 h-3" aria-hidden="true" />
                    Cancel
                  </button>
                )}
              </div>

              {showLogs && (
                <pre
                  ref={logsPreRef}
                  data-testid="ffmpeg-logs-output"
                  className="max-h-44 overflow-auto p-3 text-[11px] font-mono leading-relaxed text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-lg whitespace-pre-wrap break-words"
                >
                  {logs.length > 0 ? logs.join('\n') : 'No logs yet.'}
                </pre>
              )}
            </div>
          )}

          {/* Show logs toggle if error occurred and logs exist */}
          {!isCompressing && error && logs.length > 0 && (
            <div className="space-y-2">
              <button
                type="button"
                aria-expanded={showLogs}
                onClick={() => setShowLogs((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
              >
                {showLogs ? (
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                Show encoder logs ({logs.length})
              </button>
              {showLogs && (
                <pre
                  ref={logsPreRef}
                  data-testid="ffmpeg-logs-output"
                  className="max-h-44 overflow-auto p-3 text-[11px] font-mono leading-relaxed text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-lg whitespace-pre-wrap break-words"
                >
                  {logs.join('\n')}
                </pre>
              )}
            </div>
          )}

          {/* Result card */}
          {result && resultUrl && (
            <div className="p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {result.withinTarget ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Within target size
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Exceeded target by +{formatBytesCompact(result.deltaBytes)}
                      </span>
                    )}
                    <span
                      data-testid="compression-engine-used"
                      className="text-[11px] font-mono text-slate-500 dark:text-slate-400"
                    >
                      (
                      {result.engineUsed.startsWith('webcodecs')
                        ? `${formatExecutedEngineLabel(result.engineUsed)} · ${formatElapsed(result.elapsedMs)}`
                        : `${formatExecutedEngineLabel(result.engineUsed)} · ${result.wasmEncoder} · ${formatElapsed(result.elapsedMs)}`}
                      )
                    </span>
                  </div>
                  <p className="text-sm font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {formatBytesCompact(result.inputBytes)} {'->'}{' '}
                    <span className="font-semibold text-slate-900 dark:text-slate-50">
                      {formatBytesCompact(result.outputBytes)}
                    </span>{' '}
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      (
                      {result.reductionPercent >= 0
                        ? `-${result.reductionPercent.toFixed(1)}%`
                        : `+${Math.abs(result.reductionPercent).toFixed(1)}%`}
                      {' · '}
                      {result.compressionRatio.toFixed(2)}:1)
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!result.withinTarget && tighterRetryKbps !== null && (
                    <button
                      type="button"
                      disabled={isCompressing}
                      onClick={handleRetryTighter}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                    >
                      Compress tighter ({tighterRetryKbps} kbps)
                    </button>
                  )}
                  <a
                    href={resultUrl}
                    download={result.filename}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download
                  </a>
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-black">
                <video
                  src={resultUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full max-h-80 object-contain"
                />
              </div>

              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
                File: {result.filename}
              </p>
            </div>
          )}
        </div>

        {/* Right column: Single Source of Truth synced summary + compressor controls */}
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Settings (synced with BitrateLab)
              </h3>
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Target Size</dt>
                <dd className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  <button
                    type="button"
                    onClick={() => onFocusControl('target-file-size')}
                    className="hover:text-blue-600 dark:hover:text-blue-400 underline decoration-dotted underline-offset-4 cursor-pointer"
                  >
                    {targetDisplay}
                  </button>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Codec</dt>
                <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                  <button
                    type="button"
                    onClick={() => onFocusControl('codec-select')}
                    className="hover:text-blue-600 dark:hover:text-blue-400 underline decoration-dotted underline-offset-4 cursor-pointer"
                  >
                    {wcEligibility.eligible ? plan.codec.label : plan.codec.wasmEncoder}
                  </button>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Container / Audio</dt>
                <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200">
                  .{plan.codec.containerExt} ·{' '}
                  {effectiveIncludeAudio
                    ? `${plan.codec.audioEncoder} ${plan.effectiveAudioBitrateKbps}k`
                    : 'no audio'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Planned Video Bitrate</dt>
                <dd
                  data-testid="compressor-planned-bitrate"
                  className={`mt-0.5 font-mono font-semibold tabular-nums ${
                    plan.status === 'error'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-blue-600 dark:text-blue-400'
                  }`}
                >
                  {plan.status === 'error'
                    ? '< 50 kbps'
                    : `${plan.videoBitrateKbps.toLocaleString('en-US')} kbps`}
                </dd>
              </div>
            </dl>

            <div className="space-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/80 dark:border-slate-800">
              <div>Engine: {plannedEngineLabel}</div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="whitespace-nowrap">
                  Overhead: {(plan.overheadRatio * 100).toFixed(1)}%
                </span>
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap">
                  Duration: {formatDuration(effectiveDurationSec)}
                </span>
                {overrideVideoBitrateKbps !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="whitespace-nowrap">Overshoot adjusted</span>
                  </>
                )}
              </div>
            </div>

            {/* Hardware mapping or fallback note (plain text-first style) */}
            {(plan.codec.mappedFromHardware || plan.codec.fallbackFromUnsupported) &&
              plan.codec.mappingNote && (
                <p className="pt-2 border-t border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  <span className="font-semibold text-amber-700 dark:text-amber-400">Note: </span>
                  {plan.codec.mappingNote}
                </p>
              )}

            {/* Additional non-hardware warnings */}
            {plan.status === 'warning' &&
              plan.warnings
                .filter((w) => w !== plan.codec.mappingNote)
                .map((w) => (
                  <p
                    key={w}
                    className="pt-2 border-t border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed"
                  >
                    <span className="font-semibold text-amber-700 dark:text-amber-400">Warning: </span>
                    {w}
                  </p>
                ))}
          </div>

          {/* Target Size control (two-way synced with BitrateLab calculator) */}
          <div className="space-y-2">
            <label
              htmlFor="compressor-target-size"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Target size
            </label>
            <div className="grid grid-cols-[1fr_auto] gap-1.5">
              <input
                id="compressor-target-size"
                type="number"
                min="0.1"
                step="any"
                disabled={isCompressing}
                value={displayedTargetSize || ''}
                onChange={(e) => handleTargetSizeInput(e.target.value)}
                className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-50"
              />
              <div
                role="group"
                aria-label="Target size unit"
                className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-900"
              >
                {(['MB', 'GB'] as const).map((unit) => (
                  <button
                    key={unit}
                    type="button"
                    disabled={isCompressing}
                    aria-pressed={targetSizeUnit === unit}
                    onClick={() => onTargetSizeUnitChange(unit)}
                    className={`px-2.5 h-8 text-xs font-mono font-medium rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                      targetSizeUnit === unit
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {unit}
                  </button>
                ))}
              </div>
            </div>
            <div
              className="grid grid-cols-5 gap-1.5"
              role="group"
              aria-label="Quick target size presets"
            >
              {TARGET_SIZE_PRESETS_MB.map((preset) => {
                const active = Math.abs(input.targetFileSizeMB - preset.mb) < 0.05;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isCompressing}
                    aria-pressed={active}
                    onClick={() => {
                      onTargetSizeUnitChange('MB');
                      onTargetFileSizeChange(preset.mb);
                    }}
                    className={`px-1.5 py-1.5 text-[11px] font-mono tabular-nums font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Video Codec control (two-way synced with BitrateLab calculator) */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Video codec
            </span>
            <div
              className="grid grid-cols-5 gap-1.5"
              role="group"
              aria-label="Compressor video codec"
            >
              {COMPRESSOR_CODEC_OPTIONS.map((opt) => {
                const active = input.codecId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isCompressing}
                    aria-pressed={active}
                    onClick={() => {
                      onSelectCodec(opt.id);
                      if (error?.code === 'CODEC_UNAVAILABLE_IN_BROWSER') {
                        setError(null);
                      }
                    }}
                    className={`px-1.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pass mode */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Compression mode
            </span>
            <div
              role="group"
              aria-label="Compression mode"
              className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg"
            >
              <button
                type="button"
                disabled={isCompressing}
                aria-pressed={passMode === '2pass'}
                onClick={() => {
                  setPassMode('2pass');
                  if (engineMode === 'webcodecs') {
                    setEngineMode('auto');
                  }
                }}
                className={`px-2.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  passMode === '2pass'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                2-pass: accurate size
              </button>
              <button
                type="button"
                disabled={isCompressing}
                aria-pressed={passMode === '1pass'}
                onClick={() => setPassMode('1pass')}
                className={`px-2.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  passMode === '1pass'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                1-pass: faster
              </button>
            </div>
          </div>

          {/* Encoder Engine */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Encoder engine
            </span>
            <div
              role="group"
              aria-label="Encoder engine"
              className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg"
            >
              <button
                type="button"
                disabled={isCompressing}
                aria-pressed={engineMode === 'auto'}
                onClick={() => setEngineMode('auto')}
                className={`px-2 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  engineMode === 'auto'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Auto
              </button>
              <button
                type="button"
                disabled={isCompressing || !webCodecsAvailable}
                aria-pressed={engineMode === 'webcodecs'}
                onClick={() => {
                  setEngineMode('webcodecs');
                  setPassMode('1pass');
                }}
                className={`px-2 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  engineMode === 'webcodecs'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                WebCodecs
              </button>
              <button
                type="button"
                disabled={isCompressing}
                aria-pressed={engineMode === 'ffmpeg'}
                onClick={() => setEngineMode('ffmpeg')}
                className={`px-2 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  engineMode === 'ffmpeg'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                FFmpeg.wasm
              </button>
            </div>
          </div>

          {/* Max Height */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Max frame height
            </span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Max frame height">
              {MAX_HEIGHT_OPTIONS.map((opt) => {
                const active = maxHeight === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={isCompressing}
                    aria-pressed={active}
                    onClick={() => setMaxHeight(opt.value)}
                    className={`px-2 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Include audio toggle */}
          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
            <div>
              <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                Keep audio track
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                {input.audioBitrateKbps > 0
                  ? `${input.audioBitrateKbps} kbps (from BitrateLab settings)`
                  : 'BitrateLab audio is set to 0 kbps (no audio)'}
              </span>
            </div>
            <input
              type="checkbox"
              disabled={isCompressing || input.audioBitrateKbps <= 0}
              checked={effectiveIncludeAudio}
              onChange={(e) => setIncludeAudio(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer disabled:cursor-not-allowed"
            />
          </label>

          {/* Primary action button */}
          <button
            type="button"
            disabled={!canStart}
            onClick={() => void executeCompression(plan)}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#111827]"
          >
            {isCompressing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Compressing...
              </>
            ) : (
              <>
                <Play className="w-4 h-4" aria-hidden="true" />
                Compress to {targetDisplay}
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
