import { encoderSupportsMaxrate, getCodecById } from './codecs';

export const MIN_VIDEO_BITRATE_KBPS = 50;
export const LOW_VIDEO_BITRATE_WARNING_KBPS = 250;
export const LARGE_TARGET_WARNING_BYTES = 300 * 1024 * 1024;
export const BYTES_PER_MIB = 1024 * 1024;
export const OVERSHOOT_SAFETY_MARGIN = 0.97; // extra 3% headroom on retry

export type PassMode = '2pass' | '1pass';
export type MaxHeightOption = null | 1080 | 720 | 480;
export type PlanStatus = 'ok' | 'warning' | 'error';

export type BrowserCodecKey = 'h264' | 'h265' | 'vp9' | 'av1' | 'vp8' | 'mpeg4' | 'mpeg2';

export interface BrowserCodecMapping {
  /** Normalized browser codec family */
  family: BrowserCodecKey;
  /** Human-readable codec label */
  label: string;
  /** Actual FFmpeg WASM encoder name */
  wasmEncoder: string;
  /** Output container id/extension without leading dot */
  containerExt: 'mp4' | 'webm';
  /** MIME type for preview Blob */
  mimeType: string;
  /** Audio encoder for this container */
  audioEncoder: 'aac' | 'libopus';
  /** Whether -maxrate is supported by the encoder */
  supportsMaxrate: boolean;
  /** Extra container/codec-specific muxer/tag flags */
  extraOutputArgs: string[];
  /** Whether the user selected a desktop hardware encoder that was mapped to software WASM */
  mappedFromHardware: boolean;
  /** Whether the selected codec is unsupported directly and fell back to a browser-safe codec */
  fallbackFromUnsupported: boolean;
  /** Original encoder string if mapped/fallback happened */
  originalEncoder: string;
  /** Explanation shown as compact hint badge in UI */
  mappingNote?: string;
}

export interface CompressionPlanInput {
  durationSec: number;
  targetSizeBytes: number;
  /** BitrateLab codecId (e.g. 'h264', 'h265', 'vp9', 'av1', 'custom') or raw encoder token (e.g. 'h264_nvenc') */
  selectedCodec: string;
  /** Optional custom FFmpeg encoder string when selectedCodec === 'custom' */
  customEncoder?: string;
  audioBitrateKbps: number;
  includeAudio: boolean;
  passMode: PassMode;
  maxHeight: MaxHeightOption;
  /** Optional explicit container overhead ratio (e.g. 0.025 to 0.03). If omitted, derived from container (2.5% to 3%). */
  overheadRatio?: number;
  /** Optional list of encoders verified to exist in the loaded WASM core */
  availableEncoders?: string[];
  /** Optional source file dimensions for informational warnings */
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface CompressionPlan {
  status: PlanStatus;
  /** Primary user-facing error or warning message */
  message?: string;
  /** All warnings when status is 'warning' or additional guidance */
  warnings: string[];
  /** Actionable advice when status === 'error' */
  advice?: string;
  durationSec: number;
  targetSizeBytes: number;
  targetSizeMiB: number;
  overheadRatio: number;
  overheadBytes: number;
  effectiveAudioBitrateKbps: number;
  videoBudgetBytes: number;
  videoBitrateKbps: number;
  maxrateKbps: number;
  bufsizeKbps: number;
  passMode: PassMode;
  maxHeight: MaxHeightOption;
  includeAudio: boolean;
  codec: BrowserCodecMapping;
}

export interface FfmpegCommandSet {
  passMode: PassMode;
  pass1Args?: string[];
  pass2Args?: string[];
  singlePassArgs?: string[];
  /** Files created in virtual FS that must be cleaned up (e.g. pass logs) */
  passLogPrefix?: string;
}

const HARDWARE_SUFFIX_PATTERN = /_(nvenc|qsv|amf|videotoolbox|vaapi)$/i;

/**
 * Container overhead ratios tuned conservatively so final muxed file fits targetSizeBytes.
 * Uses 2.5% to 3% as required for MP4/WebM (higher for broadcast containers).
 */
export function getContainerOverheadRatio(containerExt: string): number {
  switch (containerExt.toLowerCase()) {
    case 'mp4':
    case 'mov':
      return 0.03;
    case 'webm':
    case 'mkv':
      return 0.025;
    case 'ts':
      return 0.06;
    default:
      return 0.03;
  }
}

/**
 * Maps any BitrateLab codecId or raw FFmpeg encoder string (including desktop GPU encoders)
 * to a deterministic software WASM encoder, container, audio codec, and muxing flags.
 */
export function resolveBrowserCodec(
  selectedCodec: string,
  customEncoder?: string,
  availableEncoders?: string[]
): BrowserCodecMapping {
  const normalizedSelected = selectedCodec.trim().toLowerCase();
  const rawToken = (
    normalizedSelected === 'custom' && customEncoder?.trim()
      ? customEncoder.trim()
      : getCodecById(normalizedSelected)?.ffmpegEncoder ?? normalizedSelected
  )
    .split(/\s+/)[0]
    ?.toLowerCase() ?? 'libx264';

  const isHardware = HARDWARE_SUFFIX_PATTERN.test(rawToken);
  const availSet = availableEncoders ? new Set(availableEncoders.map((e) => e.toLowerCase())) : null;

  const isH264 =
    normalizedSelected === 'h264' ||
    rawToken === 'libx264' ||
    rawToken === 'h264' ||
    /^h264_(nvenc|qsv|amf|videotoolbox|vaapi)$/i.test(rawToken);

  if (isH264) {
    return {
      family: 'h264',
      label: 'H.264 / AVC',
      wasmEncoder: 'libx264',
      containerExt: 'mp4',
      mimeType: 'video/mp4',
      audioEncoder: 'aac',
      supportsMaxrate: true,
      extraOutputArgs: ['-movflags', '+faststart'],
      mappedFromHardware: isHardware,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
      mappingNote: isHardware
        ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software libx264.`
        : undefined,
    };
  }

  const isH265 =
    normalizedSelected === 'h265' ||
    normalizedSelected === 'hevc' ||
    rawToken === 'libx265' ||
    rawToken === 'hevc' ||
    rawToken === 'h265' ||
    /^(hevc|h265)_(nvenc|qsv|amf|videotoolbox|vaapi)$/i.test(rawToken);

  if (isH265) {
    return {
      family: 'h265',
      label: 'H.265 / HEVC',
      wasmEncoder: 'libx265',
      containerExt: 'mp4',
      mimeType: 'video/mp4',
      audioEncoder: 'aac',
      supportsMaxrate: true,
      extraOutputArgs: ['-tag:v', 'hvc1', '-movflags', '+faststart'],
      mappedFromHardware: isHardware,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
      mappingNote: isHardware
        ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software libx265.`
        : undefined,
    };
  }

  const isVp9 =
    normalizedSelected === 'vp9' ||
    rawToken === 'libvpx-vp9' ||
    rawToken === 'vp9' ||
    /^vp9_(nvenc|qsv|amf|videotoolbox|vaapi)$/i.test(rawToken);

  if (isVp9) {
    return {
      family: 'vp9',
      label: 'VP9',
      wasmEncoder: 'libvpx-vp9',
      containerExt: 'webm',
      mimeType: 'video/webm',
      audioEncoder: 'libopus',
      supportsMaxrate: true,
      extraOutputArgs: [],
      mappedFromHardware: isHardware,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
      mappingNote: isHardware
        ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software libvpx-vp9.`
        : undefined,
    };
  }

  const isAv1 =
    normalizedSelected === 'av1' ||
    rawToken === 'libaom-av1' ||
    rawToken === 'libsvtav1' ||
    rawToken === 'librav1e' ||
    rawToken === 'av1' ||
    /^av1_(nvenc|qsv|amf|videotoolbox|vaapi)$/i.test(rawToken);

  if (isAv1) {
    // Prefer whichever AV1 encoder is actually present in the active WASM core.
    let wasmEncoder: 'libaom-av1' | 'libsvtav1' = 'libaom-av1';
    if (availSet) {
      if (availSet.has('libsvtav1') && !availSet.has('libaom-av1')) {
        wasmEncoder = 'libsvtav1';
      } else if (availSet.has('libaom-av1')) {
        wasmEncoder = 'libaom-av1';
      } else if (availSet.has('libsvtav1')) {
        wasmEncoder = 'libsvtav1';
      }
    } else if (rawToken === 'libsvtav1') {
      wasmEncoder = 'libsvtav1';
    }

    const useMp4 = wasmEncoder === 'libsvtav1';
    return {
      family: 'av1',
      label: 'AV1',
      wasmEncoder,
      containerExt: useMp4 ? 'mp4' : 'webm',
      mimeType: useMp4 ? 'video/mp4' : 'video/webm',
      audioEncoder: useMp4 ? 'aac' : 'libopus',
      supportsMaxrate: encoderSupportsMaxrate(wasmEncoder),
      extraOutputArgs: useMp4 ? ['-movflags', '+faststart'] : [],
      mappedFromHardware: isHardware,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
      mappingNote: isHardware
        ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software ${wasmEncoder}.`
        : undefined,
    };
  }

  const isVp8 =
    normalizedSelected === 'vp8' ||
    rawToken === 'libvpx' ||
    rawToken === 'vp8' ||
    /^vp8_(nvenc|qsv|amf|videotoolbox|vaapi)$/i.test(rawToken);

  if (isVp8) {
    return {
      family: 'vp8',
      label: 'VP8',
      wasmEncoder: 'libvpx',
      containerExt: 'webm',
      mimeType: 'video/webm',
      audioEncoder: 'libopus',
      supportsMaxrate: true,
      extraOutputArgs: [],
      mappedFromHardware: isHardware,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
      mappingNote: isHardware
        ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software libvpx.`
        : undefined,
    };
  }

  const isMpeg4 = normalizedSelected === 'mpeg4' || rawToken === 'mpeg4';
  if (isMpeg4) {
    return {
      family: 'mpeg4',
      label: 'MPEG-4 Part 2',
      wasmEncoder: 'mpeg4',
      containerExt: 'mp4',
      mimeType: 'video/mp4',
      audioEncoder: 'aac',
      supportsMaxrate: true,
      extraOutputArgs: ['-movflags', '+faststart'],
      mappedFromHardware: false,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
    };
  }

  const isMpeg2 = normalizedSelected === 'mpeg2' || rawToken === 'mpeg2video';
  if (isMpeg2) {
    return {
      family: 'mpeg2',
      label: 'MPEG-2',
      wasmEncoder: 'mpeg2video',
      containerExt: 'mp4',
      mimeType: 'video/mp4',
      audioEncoder: 'aac',
      supportsMaxrate: true,
      extraOutputArgs: ['-movflags', '+faststart'],
      mappedFromHardware: false,
      fallbackFromUnsupported: false,
      originalEncoder: rawToken,
    };
  }

  // Mezzanine, lossless, raw, VVC, or arbitrary custom encoders map deterministically to libx264
  // for predictable target-size compression in browser WASM.
  return {
    family: 'h264',
    label: 'H.264 / AVC',
    wasmEncoder: 'libx264',
    containerExt: 'mp4',
    mimeType: 'video/mp4',
    audioEncoder: 'aac',
    supportsMaxrate: true,
    extraOutputArgs: ['-movflags', '+faststart'],
    mappedFromHardware: isHardware,
    fallbackFromUnsupported: true,
    originalEncoder: rawToken,
    mappingNote: isHardware
      ? `Hardware encoder ${rawToken} is unavailable in the browser; mapped to software libx264.`
      : `Codec ${rawToken} is not supported for target-size compression in the browser; using libx264 (MP4) instead.`,
  };
}

/**
 * Pure target-size compression plan calculator.
 * Uses BitrateLab's storage convention: decimal bps (1 kbps = 1,000 bps) and binary MiB for display (1 MiB = 1024^2 bytes).
 */
export function buildCompressionPlan(input: CompressionPlanInput): CompressionPlan {
  const codec = resolveBrowserCodec(
    input.selectedCodec,
    input.customEncoder,
    input.availableEncoders
  );

  const overheadRatio =
    typeof input.overheadRatio === 'number' && Number.isFinite(input.overheadRatio)
      ? Math.min(0.25, Math.max(0, input.overheadRatio))
      : getContainerOverheadRatio(codec.containerExt);

  const durationSec = Number.isFinite(input.durationSec) ? input.durationSec : 0;
  const targetSizeBytes = Number.isFinite(input.targetSizeBytes) ? input.targetSizeBytes : 0;
  const effectiveAudioBitrateKbps =
    input.includeAudio && Number.isFinite(input.audioBitrateKbps) && input.audioBitrateKbps > 0
      ? Math.round(input.audioBitrateKbps)
      : 0;

  const targetSizeMiB = targetSizeBytes > 0 ? targetSizeBytes / BYTES_PER_MIB : 0;
  const overheadBytes = targetSizeBytes > 0 ? Math.round(targetSizeBytes * overheadRatio) : 0;

  const baseError = (message: string, advice: string): CompressionPlan => ({
    status: 'error',
    message,
    advice,
    warnings: [],
    durationSec,
    targetSizeBytes,
    targetSizeMiB,
    overheadRatio,
    overheadBytes,
    effectiveAudioBitrateKbps,
    videoBudgetBytes: 0,
    videoBitrateKbps: 0,
    maxrateKbps: 0,
    bufsizeKbps: 0,
    passMode: input.passMode,
    maxHeight: input.maxHeight,
    includeAudio: input.includeAudio,
    codec,
  });

  if (durationSec <= 0) {
    return baseError(
      'Invalid video duration (must be greater than 0s).',
      'Select a valid video file or enter a clip duration in the calculator.'
    );
  }

  if (targetSizeBytes <= 0) {
    return baseError(
      'Target file size must be greater than 0.',
      'Increase Target File Size in the BitrateLab controls.'
    );
  }

  // Reserve container overhead using division: payload = target / (1 + overheadRatio),
  // matching BitrateLab's target_size formula exactly.
  const totalBits = targetSizeBytes * 8;
  const totalAvailableKbps = totalBits / durationSec / 1000;
  const netPayloadKbps = totalAvailableKbps / (1 + overheadRatio);
  const rawVideoBitrateKbps = netPayloadKbps - effectiveAudioBitrateKbps;
  const videoBitrateKbps = Math.floor(rawVideoBitrateKbps);
  const videoBudgetBytes = Math.max(0, Math.floor((Math.max(0, rawVideoBitrateKbps) * 1000 * durationSec) / 8));

  if (videoBitrateKbps < MIN_VIDEO_BITRATE_KBPS) {
    const formattedSolved = rawVideoBitrateKbps <= 0 ? '<= 0' : String(Math.round(rawVideoBitrateKbps));
    return baseError(
      `Calculated video bitrate (${formattedSolved} kbps) is below the ${MIN_VIDEO_BITRATE_KBPS} kbps minimum.`,
      'Lower audio bitrate (or disable audio), reduce output height, or increase Target File Size.'
    );
  }

  const maxrateKbps = Math.round(videoBitrateKbps * 1.15);
  const bufsizeKbps = Math.round(videoBitrateKbps * 2);

  const warnings: string[] = [];

  if (videoBitrateKbps < LOW_VIDEO_BITRATE_WARNING_KBPS) {
    warnings.push(
      `Low video bitrate (${videoBitrateKbps} kbps). Compression artifacts are likely; consider capping height to 480p or increasing target size.`
    );
  }

  if (targetSizeBytes > LARGE_TARGET_WARNING_BYTES) {
    warnings.push(
      `Large target size (${targetSizeMiB.toFixed(1)} MiB). In-memory browser processing (MEMFS) may require substantial RAM.`
    );
  }

  if (codec.mappingNote) {
    warnings.push(codec.mappingNote);
  }

  if (codec.family === 'av1' && durationSec > 60) {
    warnings.push(
      'Single-threaded WebAssembly AV1 encoding is significantly slower than H.264 or VP9.'
    );
  }

  return {
    status: warnings.length > 0 ? 'warning' : 'ok',
    message: warnings[0],
    warnings,
    durationSec,
    targetSizeBytes,
    targetSizeMiB,
    overheadRatio,
    overheadBytes,
    effectiveAudioBitrateKbps,
    videoBudgetBytes,
    videoBitrateKbps,
    maxrateKbps,
    bufsizeKbps,
    passMode: input.passMode,
    maxHeight: input.maxHeight,
    includeAudio: input.includeAudio,
    codec,
  };
}

/**
 * Generates FFmpeg CLI argument arrays for 2-pass or 1-pass ABR target-size compression.
 * Preserves even pixel dimensions when downscaling with maxHeight.
 */
export function buildFfmpegArgs(
  plan: CompressionPlan,
  inputPath: string,
  outputPath: string,
  passLogPrefix = 'ffmpeg2pass'
): FfmpegCommandSet {
  if (plan.status === 'error' || plan.videoBitrateKbps < MIN_VIDEO_BITRATE_KBPS) {
    throw new Error(
      plan.message ?? `Cannot build FFmpeg args: video bitrate must be >= ${MIN_VIDEO_BITRATE_KBPS} kbps.`
    );
  }

  const videoArgs: string[] = ['-c:v', plan.codec.wasmEncoder];

  if (plan.maxHeight !== null) {
    videoArgs.push('-vf', `scale=-2:min(ih\\,${plan.maxHeight})`);
  }

  // Browser-friendly pixel format for wide playback compatibility
  if (
    plan.codec.wasmEncoder === 'libx264' ||
    plan.codec.wasmEncoder === 'libx265' ||
    plan.codec.wasmEncoder === 'libvpx-vp9' ||
    plan.codec.wasmEncoder === 'libvpx' ||
    plan.codec.wasmEncoder === 'libaom-av1' ||
    plan.codec.wasmEncoder === 'mpeg4' ||
    plan.codec.wasmEncoder === 'mpeg2video'
  ) {
    videoArgs.push('-pix_fmt', 'yuv420p');
  }

  // Fast software presets suited for single-threaded WASM while preserving ABR accuracy
  if (plan.codec.wasmEncoder === 'libx264' || plan.codec.wasmEncoder === 'libx265') {
    videoArgs.push('-preset', 'medium');
  } else if (plan.codec.wasmEncoder === 'libvpx-vp9') {
    videoArgs.push('-deadline', 'good', '-cpu-used', '4', '-row-mt', '1');
  } else if (plan.codec.wasmEncoder === 'libaom-av1') {
    videoArgs.push('-cpu-used', '8', '-row-mt', '1');
  } else if (plan.codec.wasmEncoder === 'libsvtav1') {
    videoArgs.push('-preset', '8');
  }

  const bitrateStr = `${plan.videoBitrateKbps}k`;
  const maxrateStr = `${plan.maxrateKbps}k`;
  const bufsizeStr = `${plan.bufsizeKbps}k`;

  const audioArgs: string[] =
    plan.includeAudio && plan.effectiveAudioBitrateKbps > 0
      ? plan.codec.audioEncoder === 'libopus'
        ? ['-c:a', plan.codec.audioEncoder, '-ar', '48000', '-b:a', `${plan.effectiveAudioBitrateKbps}k`]
        : ['-c:a', plan.codec.audioEncoder, '-b:a', `${plan.effectiveAudioBitrateKbps}k`]
      : ['-an'];

  if (plan.passMode === '1pass') {
    const rateArgs = plan.codec.supportsMaxrate
      ? ['-b:v', bitrateStr, '-maxrate', maxrateStr, '-bufsize', bufsizeStr]
      : ['-b:v', bitrateStr, '-bufsize', bufsizeStr];

    return {
      passMode: '1pass',
      singlePassArgs: [
        '-y',
        '-i',
        inputPath,
        ...videoArgs,
        ...rateArgs,
        ...audioArgs,
        ...plan.codec.extraOutputArgs,
        outputPath,
      ],
    };
  }

  const rateArgsPass1 = ['-b:v', bitrateStr];
  const rateArgsPass2 = plan.codec.supportsMaxrate
    ? ['-b:v', bitrateStr, '-maxrate', maxrateStr, '-bufsize', bufsizeStr]
    : ['-b:v', bitrateStr, '-bufsize', bufsizeStr];

  const pass1ControlArgs =
    plan.codec.wasmEncoder === 'libx265'
      ? ['-x265-params', `pass=1:stats=${passLogPrefix}-0.log`]
      : ['-pass', '1', '-passlogfile', passLogPrefix];

  const pass2ControlArgs =
    plan.codec.wasmEncoder === 'libx265'
      ? ['-x265-params', `pass=2:stats=${passLogPrefix}-0.log`]
      : ['-pass', '2', '-passlogfile', passLogPrefix];

  const pass1Args = [
    '-y',
    '-i',
    inputPath,
    ...videoArgs,
    ...rateArgsPass1,
    ...pass1ControlArgs,
    '-an',
    '-f',
    'null',
    '/dev/null',
  ];

  const pass2Args = [
    '-y',
    '-i',
    inputPath,
    ...videoArgs,
    ...rateArgsPass2,
    ...pass2ControlArgs,
    ...audioArgs,
    ...plan.codec.extraOutputArgs,
    outputPath,
  ];

  return {
    passMode: '2pass',
    pass1Args,
    pass2Args,
    passLogPrefix,
  };
}

/**
 * Computes a tighter video bitrate after an overshoot so the retry lands under targetBytes.
 * Applies an additional 3% safety margin and enforces the 50 kbps floor.
 */
export function computeTighterBitrate(
  prevVideoBitrateKbps: number,
  actualBytes: number,
  targetBytes: number
): number {
  if (
    !Number.isFinite(prevVideoBitrateKbps) ||
    !Number.isFinite(actualBytes) ||
    !Number.isFinite(targetBytes) ||
    actualBytes <= 0 ||
    targetBytes <= 0 ||
    prevVideoBitrateKbps <= 0
  ) {
    return MIN_VIDEO_BITRATE_KBPS;
  }

  if (actualBytes <= targetBytes) {
    return Math.max(MIN_VIDEO_BITRATE_KBPS, Math.round(prevVideoBitrateKbps));
  }

  const scaled = Math.floor(prevVideoBitrateKbps * (targetBytes / actualBytes) * OVERSHOOT_SAFETY_MARGIN);
  return Math.max(MIN_VIDEO_BITRATE_KBPS, scaled);
}

/**
 * Formats target size into a compact filename label (e.g. "8MiB", "25MiB", "1.5GiB").
 */
export function formatTargetLabel(targetSizeBytes: number): string {
  const mib = targetSizeBytes / BYTES_PER_MIB;
  if (mib >= 1024) {
    const gib = mib / 1024;
    return `${Number.isInteger(gib) ? gib : gib.toFixed(1)}GiB`;
  }
  if (mib >= 10) {
    return `${Math.round(mib)}MiB`;
  }
  return `${Number.isInteger(mib) ? mib : mib.toFixed(1)}MiB`;
}

/**
 * Produces a deterministic, filesystem-safe output filename:
 * `<sanitized_stem>_<targetLabel>_<codec>.<ext>`
 */
export function sanitizeOutputFilename(
  originalName: string,
  targetLabel: string,
  codec: string,
  ext: string
): string {
  const base = originalName.trim().replace(/^.*[\\/]/, '');
  const dotIndex = base.lastIndexOf('.');
  const rawStem = dotIndex === 0 ? '' : dotIndex > 0 ? base.slice(0, dotIndex) : base;

  const cleanPart = (value: string, fallback: string) => {
    const cleaned = value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._-]+|[._-]+$/g, '');
    return cleaned || fallback;
  };

  const stem = cleanPart(rawStem, 'video').slice(0, 64);
  const safeTarget = cleanPart(targetLabel, 'target');
  const safeCodec = cleanPart(codec.toLowerCase(), 'h264');
  const safeExt = cleanPart(ext.toLowerCase().replace(/^\./, ''), 'mp4');

  return `${stem}_${safeTarget}_${safeCodec}.${safeExt}`;
}

/**
 * Parses `ffmpeg -encoders` stdout/stderr log lines to extract available encoder names.
 */
export function parseFfmpegEncoders(logLines: string[]): string[] {
  const encoders = new Set<string>();
  // Standard line format: " V..... libx264              libx264 H.264 / AVC / ..."
  const lineRegex = /^\s*[VASFXBD.]{6}\s+([a-zA-Z0-9_-]+)\s+/;
  for (const line of logLines) {
    const match = lineRegex.exec(line);
    if (match?.[1] && match[1] !== '=') {
      encoders.add(match[1].toLowerCase());
    }
  }
  return Array.from(encoders);
}
