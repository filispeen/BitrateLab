import {
  BitDepth,
  ChromaSubsampling,
  CONTAINER_PRESETS,
  VIDEO_CODECS,
  VideoCodecSpec,
  encoderSupportsMaxrate,
  getCodecById,
} from './codecs';

export type CalculatorMode = 'estimate' | 'target_size';

export interface CustomCodecConfig {
  name: string;
  ffmpegEncoder: string;
  scalingModel: 'interframe' | 'mezzanine' | 'uncompressed';
  /** Relative to H.264 = 1.0 (for interframe) */
  efficiencyFactor: number;
  /** Reference Mbps at 1080p 29.97fps (for mezzanine) */
  referenceMbps1080p30: number;
}

export interface BitrateInput {
  mode: CalculatorMode;
  codecId: string;
  customCodec: CustomCodecConfig;
  width: number;
  height: number;
  fps: number;
  /** Continuous motion / scene complexity multiplier (0.5 to 6.0; 2.0 is standard medium motion) */
  motionFactor: number;
  bitDepth: BitDepth;
  chroma: ChromaSubsampling;
  hdr: boolean;
  audioBitrateKbps: number;
  containerId: string;
  /** Duration in seconds */
  durationSeconds: number;
  /** Used in target_size mode: desired total file size in MB (decimal MB = 1,000,000 bytes or MiB; we use binary MiB = 1024^2 bytes for storage clarity, noted explicitly) */
  targetFileSizeMB: number;
}

export interface QualityAssessment {
  tier: 'Ultra / Archival' | 'High Fidelity' | 'Balanced' | 'Compressed' | 'Severely Constrained';
  tone: 'emerald' | 'blue' | 'amber' | 'rose';
  detail: string;
}

export interface BitrateResult {
  valid: boolean;
  error?: string;
  codecName: string;
  codecShortName: string;
  scalingModel: VideoCodecSpec['scalingModel'];
  /** Recommended or solved video bitrate in Mbps */
  videoBitrateMbps: number;
  videoBitrateKbps: number;
  /** Practical VBR range in Mbps */
  minVideoBitrateMbps: number;
  maxVideoBitrateMbps: number;
  audioBitrateMbps: number;
  containerOverheadMbps: number;
  totalBitrateMbps: number;
  /** Bits Per Pixel (video bitrate / (w * h * fps)) */
  bpp: number;
  /** Exact uncompressed raw video bitrate in Mbps */
  uncompressedMbps: number;
  /** Compression ratio (uncompressed / videoBitrate) */
  compressionRatio: number;
  /** Total pixels per frame */
  pixelsPerFrame: number;
  /** Pixels per second */
  pixelsPerSecond: number;
  /** Reduced aspect ratio label e.g. 16:9 */
  aspectRatioLabel: string;
  /** Storage estimates (in MiB, GiB) */
  fileSizeMB: number;
  fileSizeGB: number;
  mbPerMinute: number;
  gbPerHour: number;
  /** Quality assessment (especially useful in target_size mode or custom BPP inspection) */
  quality: QualityAssessment;
  /** Generated FFmpeg encoding command */
  ffmpegCommand: string;
}

export interface CodecComparisonRow {
  codecId: string;
  name: string;
  shortName: string;
  category: VideoCodecSpec['category'];
  videoBitrateMbps: number;
  totalBitrateMbps: number;
  bpp: number;
  compressionRatio: number;
  gbPerHour: number;
  relativeToActivePercent: number;
}

export interface ScalingPoint {
  fps: number;
  activeMbps: number;
  h264Mbps: number;
  bpp: number;
}

/**
 * Average number of color component samples per pixel for a given chroma subsampling.
 * 4:2:0 -> 1 Y + 0.25 Cb + 0.25 Cr = 1.5 samples/px
 * 4:2:2 -> 1 Y + 0.5 Cb + 0.5 Cr = 2.0 samples/px
 * 4:4:4 -> 1 Y + 1 Cb + 1 Cr = 3.0 samples/px
 * 4:4:4:4 -> 1 Y + 1 Cb + 1 Cr + 1 Alpha = 4.0 samples/px
 */
export function getChromaSamplesPerPixel(chroma: ChromaSubsampling): number {
  switch (chroma) {
    case '4:2:0':
      return 1.5;
    case '4:2:2':
      return 2.0;
    case '4:4:4':
      return 3.0;
    case '4:4:4:4':
      return 4.0;
  }
}

export function calculateUncompressedMbps(
  width: number,
  height: number,
  fps: number,
  bitDepth: BitDepth,
  chroma: ChromaSubsampling
): number {
  const samplesPerPixel = getChromaSamplesPerPixel(chroma);
  const bitsPerSecond = width * height * fps * samplesPerPixel * bitDepth;
  return bitsPerSecond / 1_000_000;
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function formatAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '-';
  const divisor = gcd(width, height);
  const rw = Math.round(width / divisor);
  const rh = Math.round(height / divisor);
  // If reduced ratio has huge primes (like 854x480 -> 427:240), show decimal + common approximation
  if (rw > 40 || rh > 40) {
    const decimal = width / height;
    if (Math.abs(decimal - 16 / 9) < 0.02) return '16:9 (approx)';
    if (Math.abs(decimal - 9 / 16) < 0.02) return '9:16 (approx)';
    if (Math.abs(decimal - 21 / 9) < 0.06) return '21:9 (approx)';
    if (Math.abs(decimal - 4 / 3) < 0.02) return '4:3 (approx)';
    return `${decimal.toFixed(2)}:1`;
  }
  return `${rw}:${rh}`;
}

/**
 * Resolves either a catalog codec or the user's custom codec definition into a VideoCodecSpec.
 */
export function resolveCodecSpec(codecId: string, customCodec: CustomCodecConfig): VideoCodecSpec {
  if (codecId === 'custom') {
    const ffmpegEncoder = customCodec.ffmpegEncoder.trim() || 'libx264';
    return {
      id: 'custom',
      name: customCodec.name.trim() || 'Custom Codec',
      shortName: customCodec.name.trim() || 'Custom',
      standard: 'User Defined',
      category: 'custom',
      scalingModel: customCodec.scalingModel,
      efficiencyFactor: Math.max(0.05, customCodec.efficiencyFactor),
      referenceMbps1080p30: Math.max(1, customCodec.referenceMbps1080p30),
      defaultChroma: '4:2:0',
      defaultBitDepth: 8,
      ffmpegEncoder,
      supportsMaxrate:
        customCodec.scalingModel === 'interframe' && encoderSupportsMaxrate(ffmpegEncoder),
      defaultContainer: 'mp4',
      notes: 'Custom codec profile with user-specified efficiency or mezzanine reference bitrate.',
    };
  }
  return getCodecById(codecId) ?? VIDEO_CODECS[0];
}

/**
 * Estimates video bitrate in Mbps for a given codec and signal specification.
 *
 * Models:
 * 1. Uncompressed: exact W * H * FPS * chromaSamples * bitDepth / 1e6.
 * 2. Lossless (e.g., FFV1): uncompressed * losslessRatio * complexityAdjustment.
 * 3. Mezzanine (ProRes / DNxHR / MJPEG): scales reference 1080p @ 29.97fps rate linearly
 *    with pixel area and framerate, with slight chroma/depth adjustment if user overrides defaults.
 * 4. Inter-frame (H.264 / H.265 / AV1 / VP9 / VVC / MPEG-2):
 *    Refined Kush-gauge model calibrated against modern streaming ladders (YouTube/Netflix/ITU):
 *    - Base H.264 reference at 1920x1080 @ 30fps, medium motion (2.0), 8-bit 4:2:0 = 7.46 Mbps (BPP ~0.120).
 *    - Sub-linear spatial scaling: (pixels / pixels_1080p)^0.86 (higher resolutions exhibit greater spatial redundancy).
 *    - Sub-linear temporal scaling: (fps / 30)^0.72 (60fps requires ~1.65x of 30fps, not 2.0x).
 *    - Motion/complexity scaling: linear with (motionFactor / 2.0) bounded cleanly.
 *    - Color pipeline multipliers for 10/12-bit, 4:2:2 / 4:4:4 chroma, and HDR headroom.
 *    - Multiplied by codec efficiencyFactor (H.264 = 1.0, H.265 = 0.65, AV1 = 0.50, VVC = 0.42).
 */
export function estimateVideoBitrateMbps(
  spec: VideoCodecSpec,
  width: number,
  height: number,
  fps: number,
  motionFactor: number,
  bitDepth: BitDepth,
  chroma: ChromaSubsampling,
  hdr: boolean
): number {
  const uncompressedMbps = calculateUncompressedMbps(width, height, fps, bitDepth, chroma);

  if (spec.scalingModel === 'uncompressed') {
    return uncompressedMbps;
  }

  if (spec.scalingModel === 'lossless') {
    const baseRatio = spec.losslessRatio ?? 0.42;
    // Higher scene entropy increases lossless bitrate modestly (0.85x to 1.25x around medium motion)
    const entropyFactor = 0.85 + Math.min(motionFactor, 6) * 0.075;
    return Math.min(uncompressedMbps, uncompressedMbps * baseRatio * entropyFactor);
  }

  if (spec.scalingModel === 'mezzanine') {
    const refMbps = spec.referenceMbps1080p30 ?? 147;
    const pixelRatio = (width * height) / (1920 * 1080);
    const fpsRatio = fps / 29.97;
    const chromaAdjustment =
      getChromaSamplesPerPixel(chroma) / getChromaSamplesPerPixel(spec.defaultChroma);
    const depthAdjustment = bitDepth > spec.defaultBitDepth ? 1 + (bitDepth - spec.defaultBitDepth) * 0.05 : 1;
    // Slight adjustment for chroma override (weighted 50% since mezzanine targets constant rate buckets)
    const colorScale = 1 + (chromaAdjustment - 1) * 0.5;
    return refMbps * pixelRatio * fpsRatio * colorScale * depthAdjustment;
  }

  // Inter-frame perceptual compression model
  const refPixels = 1920 * 1080;
  const pixelRatio = (width * height) / refPixels;
  const spatialScale = Math.pow(pixelRatio, 0.86);
  const temporalScale = Math.pow(fps / 30, 0.72);
  const motionScale = motionFactor / 2.0;

  // Color overhead for inter-frame codecs
  const chromaScale =
    chroma === '4:2:0' ? 1.0 : chroma === '4:2:2' ? 1.22 : chroma === '4:4:4' ? 1.48 : 1.72;
  const bitDepthScale = bitDepth === 8 ? 1.0 : bitDepth === 10 ? 1.08 : bitDepth === 12 ? 1.18 : 1.32;
  const hdrScale = hdr ? 1.18 : 1.0;

  // Reference H.264 1080p 30fps medium motion (factor 2.0) = 7.5 Mbps
  const h264RefMbps = 7.5;
  const estimated =
    h264RefMbps *
    spatialScale *
    temporalScale *
    motionScale *
    chromaScale *
    bitDepthScale *
    hdrScale *
    spec.efficiencyFactor;

  return Math.min(uncompressedMbps, Math.max(0.05, estimated));
}

export function assessQuality(
  videoBitrateMbps: number,
  recommendedMbps: number,
  scalingModel: VideoCodecSpec['scalingModel']
): QualityAssessment {
  if (scalingModel === 'uncompressed' || scalingModel === 'lossless') {
    return {
      tier: 'Ultra / Archival',
      tone: 'emerald',
      detail: 'Mathematically lossless or raw pixel fidelity with zero generational loss.',
    };
  }
  const ratio = recommendedMbps > 0 ? videoBitrateMbps / recommendedMbps : 1;
  if (ratio >= 1.35) {
    return {
      tier: 'Ultra / Archival',
      tone: 'emerald',
      detail: 'Generous headroom preserving subtle textures, gradients, and high-motion detail.',
    };
  }
  if (ratio >= 0.9) {
    return {
      tier: 'High Fidelity',
      tone: 'blue',
      detail: 'Transparent to near-transparent visual quality for this codec and framerate.',
    };
  }
  if (ratio >= 0.6) {
    return {
      tier: 'Balanced',
      tone: 'blue',
      detail: 'Practical bandwidth-saving bitrate with minor softening in complex scenes.',
    };
  }
  if (ratio >= 0.35) {
    return {
      tier: 'Compressed',
      tone: 'amber',
      detail: 'Noticeable blocking or banding likely during rapid motion; consider lowering resolution or fps.',
    };
  }
  return {
    tier: 'Severely Constrained',
    tone: 'rose',
    detail: 'Bitrate is well below the codec floor for this resolution; artifacts will be pronounced.',
  };
}

export function getFfmpegPixelFormat(chroma: ChromaSubsampling, bitDepth: BitDepth): string {
  const chromaKey =
    chroma === '4:2:0'
      ? 'yuv420p'
      : chroma === '4:2:2'
      ? 'yuv422p'
      : chroma === '4:4:4'
      ? 'yuv444p'
      : 'yuva444p';
  if (bitDepth === 8) return chromaKey;
  return `${chromaKey}${bitDepth}le`;
}

export function buildFfmpegCommand(
  spec: VideoCodecSpec,
  width: number,
  height: number,
  fps: number,
  videoBitrateKbps: number,
  audioBitrateKbps: number,
  chroma: ChromaSubsampling,
  bitDepth: BitDepth,
  containerExt: string
): string {
  const pixFmt = getFfmpegPixelFormat(chroma, bitDepth);
  const fpsFormatted = Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/0+$/, '');
  const bitrateK = Math.max(50, Math.round(videoBitrateKbps));
  const maxrateK = Math.round(bitrateK * 1.25);
  const bufsizeK = Math.round(bitrateK * 2.0);
  const audioPart =
    audioBitrateKbps <= 0
      ? '-an'
      : audioBitrateKbps >= 1536
      ? '-c:a pcm_s16le'
      : `-c:a aac -b:a ${Math.round(audioBitrateKbps)}k`;

  const isFixedRateModel =
    spec.scalingModel === 'uncompressed' ||
    spec.scalingModel === 'lossless' ||
    spec.scalingModel === 'mezzanine';

  const supportsMaxrate = !isFixedRateModel && spec.supportsMaxrate;

  const rateFlags = isFixedRateModel
    ? ''
    : supportsMaxrate
    ? ` -b:v ${bitrateK}k -maxrate ${maxrateK}k -bufsize ${bufsizeK}k`
    : ` -b:v ${bitrateK}k -bufsize ${bufsizeK}k`;

  return `ffmpeg -i input.mov -vf "scale=${Math.round(width)}:${Math.round(height)},fps=${fpsFormatted}" -c:v ${spec.ffmpegEncoder}${rateFlags} -pix_fmt ${pixFmt} ${audioPart} output.${containerExt}`;
}

export function calculateBitrate(input: BitrateInput): BitrateResult {
  const spec = resolveCodecSpec(input.codecId, input.customCodec);
  const container =
    CONTAINER_PRESETS.find((c) => c.id === input.containerId) ?? CONTAINER_PRESETS[0];

  const emptyFailure = (error: string): BitrateResult => ({
    valid: false,
    error,
    codecName: spec.name,
    codecShortName: spec.shortName,
    scalingModel: spec.scalingModel,
    videoBitrateMbps: 0,
    videoBitrateKbps: 0,
    minVideoBitrateMbps: 0,
    maxVideoBitrateMbps: 0,
    audioBitrateMbps: 0,
    containerOverheadMbps: 0,
    totalBitrateMbps: 0,
    bpp: 0,
    uncompressedMbps: 0,
    compressionRatio: 0,
    pixelsPerFrame: 0,
    pixelsPerSecond: 0,
    aspectRatioLabel: '-',
    fileSizeMB: 0,
    fileSizeGB: 0,
    mbPerMinute: 0,
    gbPerHour: 0,
    quality: {
      tier: 'Severely Constrained',
      tone: 'rose',
      detail: error,
    },
    ffmpegCommand: '',
  });

  if (!Number.isFinite(input.width) || input.width < 16 || input.width > 32768) {
    return emptyFailure('Resolution width must be between 16 px and 32,768 px.');
  }
  if (!Number.isFinite(input.height) || input.height < 16 || input.height > 32768) {
    return emptyFailure('Resolution height must be between 16 px and 32,768 px.');
  }
  if (!Number.isFinite(input.fps) || input.fps <= 0 || input.fps > 10000) {
    return emptyFailure('Framerate must be greater than 0 and at most 10,000 fps.');
  }
  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) {
    return emptyFailure('Duration must be greater than 0 seconds.');
  }
  if (!Number.isFinite(input.audioBitrateKbps) || input.audioBitrateKbps < 0) {
    return emptyFailure('Audio bitrate cannot be negative.');
  }

  const pixelsPerFrame = input.width * input.height;
  const pixelsPerSecond = pixelsPerFrame * input.fps;
  const uncompressedMbps = calculateUncompressedMbps(
    input.width,
    input.height,
    input.fps,
    input.bitDepth,
    input.chroma
  );

  const recommendedVideoMbps = estimateVideoBitrateMbps(
    spec,
    input.width,
    input.height,
    input.fps,
    input.motionFactor,
    input.bitDepth,
    input.chroma,
    input.hdr
  );

  const audioBitrateMbps = input.audioBitrateKbps / 1000;
  const overheadFactor = container.overheadPercent / 100;

  let videoBitrateMbps = recommendedVideoMbps;

  if (input.mode === 'target_size') {
    if (!Number.isFinite(input.targetFileSizeMB) || input.targetFileSizeMB <= 0) {
      return emptyFailure('Target file size must be greater than 0 MB.');
    }
    // Using binary MiB (1 MB = 1024 * 1024 bytes = 8,388,608 bits)
    const totalBits = input.targetFileSizeMB * 1024 * 1024 * 8;
    const totalAvailableMbps = totalBits / input.durationSeconds / 1_000_000;
    const netPayloadMbps = totalAvailableMbps / (1 + overheadFactor);
    const solvedVideoMbps = netPayloadMbps - audioBitrateMbps;

    if (solvedVideoMbps <= 0) {
      return emptyFailure(
        `Target size (${input.targetFileSizeMB} MB) is too small to fit the audio track (${input.audioBitrateKbps} kbps) and container overhead over this duration.`
      );
    }
    videoBitrateMbps = solvedVideoMbps;
  }

  const payloadMbps = videoBitrateMbps + audioBitrateMbps;
  const containerOverheadMbps = payloadMbps * overheadFactor;
  const totalBitrateMbps = payloadMbps + containerOverheadMbps;
  const videoBitrateKbps = videoBitrateMbps * 1000;

  // VBR range (+/- 20% for interframe, +/- 8% for mezzanine/lossless, exact for uncompressed)
  const spread =
    spec.scalingModel === 'uncompressed'
      ? 0
      : spec.scalingModel === 'interframe'
      ? 0.2
      : 0.08;
  const minVideoBitrateMbps = Math.max(0.05, videoBitrateMbps * (1 - spread));
  const maxVideoBitrateMbps = Math.min(uncompressedMbps, videoBitrateMbps * (1 + spread));

  const bpp = (videoBitrateMbps * 1_000_000) / pixelsPerSecond;
  const compressionRatio = videoBitrateMbps > 0 ? uncompressedMbps / videoBitrateMbps : 0;

  // Storage size in binary MiB and GiB
  const totalBytes = (totalBitrateMbps * 1_000_000 * input.durationSeconds) / 8;
  const fileSizeMB = totalBytes / (1024 * 1024);
  const fileSizeGB = fileSizeMB / 1024;
  const mbPerMinute = (totalBitrateMbps * 1_000_000 * 60) / 8 / (1024 * 1024);
  const gbPerHour = (mbPerMinute * 60) / 1024;

  const quality = assessQuality(videoBitrateMbps, recommendedVideoMbps, spec.scalingModel);

  const ffmpegCommand = buildFfmpegCommand(
    spec,
    input.width,
    input.height,
    input.fps,
    videoBitrateKbps,
    input.audioBitrateKbps,
    input.chroma,
    input.bitDepth,
    container.ext
  );

  return {
    valid: true,
    codecName: spec.name,
    codecShortName: spec.shortName,
    scalingModel: spec.scalingModel,
    videoBitrateMbps,
    videoBitrateKbps,
    minVideoBitrateMbps,
    maxVideoBitrateMbps,
    audioBitrateMbps,
    containerOverheadMbps,
    totalBitrateMbps,
    bpp,
    uncompressedMbps,
    compressionRatio,
    pixelsPerFrame,
    pixelsPerSecond,
    aspectRatioLabel: formatAspectRatio(input.width, input.height),
    fileSizeMB,
    fileSizeGB,
    mbPerMinute,
    gbPerHour,
    quality,
    ffmpegCommand,
  };
}

export function buildCodecComparisonMatrix(
  input: BitrateInput,
  activeResult: BitrateResult
): CodecComparisonRow[] {
  const candidates: VideoCodecSpec[] = [...VIDEO_CODECS];
  if (input.codecId === 'custom') {
    candidates.unshift(resolveCodecSpec('custom', input.customCodec));
  }

  const baseActive = activeResult.valid && activeResult.videoBitrateMbps > 0 ? activeResult.videoBitrateMbps : 1;

  return candidates.map((spec) => {
    const res = calculateBitrate({
      ...input,
      mode: 'estimate',
      codecId: spec.id,
    });
    return {
      codecId: spec.id,
      name: spec.name,
      shortName: spec.shortName,
      category: spec.category,
      videoBitrateMbps: res.videoBitrateMbps,
      totalBitrateMbps: res.totalBitrateMbps,
      bpp: res.bpp,
      compressionRatio: res.compressionRatio,
      gbPerHour: res.gbPerHour,
      relativeToActivePercent: (res.videoBitrateMbps / baseActive) * 100,
    };
  });
}

export function buildFramerateScalingCurve(input: BitrateInput): ScalingPoint[] {
  const sampleFps = [15, 24, 30, 48, 60, 90, 120, 144, 180, 240];
  // Include user's exact fps if it falls inside [10, 300] and isn't already close
  const merged = [...sampleFps];
  if (input.fps >= 10 && input.fps <= 300 && !merged.some((f) => Math.abs(f - input.fps) < 0.5)) {
    merged.push(Number(input.fps.toFixed(2)));
    merged.sort((a, b) => a - b);
  }

  return merged.map((fps) => {
    const active = calculateBitrate({ ...input, mode: 'estimate', fps });
    const h264 = calculateBitrate({ ...input, mode: 'estimate', codecId: 'h264', fps });
    return {
      fps,
      activeMbps: active.videoBitrateMbps,
      h264Mbps: h264.videoBitrateMbps,
      bpp: active.bpp,
    };
  });
}

export function formatBitrate(mbps: number): { value: string; unit: string } {
  if (!Number.isFinite(mbps) || mbps <= 0) return { value: '0.00', unit: 'Mbps' };
  if (mbps < 1) {
    return { value: Math.round(mbps * 1000).toLocaleString('en-US'), unit: 'kbps' };
  }
  if (mbps >= 1000) {
    return { value: (mbps / 1000).toFixed(2), unit: 'Gbps' };
  }
  if (mbps >= 100) {
    return { value: mbps.toFixed(1), unit: 'Mbps' };
  }
  return { value: mbps.toFixed(2), unit: 'Mbps' };
}

export function formatStorageSize(mb: number): { value: string; unit: string } {
  if (!Number.isFinite(mb) || mb <= 0) return { value: '0.0', unit: 'MB' };
  if (mb >= 1024 * 1024) {
    return { value: (mb / (1024 * 1024)).toFixed(2), unit: 'TB' };
  }
  if (mb >= 1024) {
    return { value: (mb / 1024).toFixed(2), unit: 'GB' };
  }
  if (mb >= 100) {
    return { value: mb.toFixed(1), unit: 'MB' };
  }
  return { value: mb.toFixed(2), unit: 'MB' };
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function formatTransferTime(fileSizeMB: number, linkSpeedMbps: number): string {
  if (fileSizeMB <= 0 || linkSpeedMbps <= 0) return '-';
  const totalBits = fileSizeMB * 1024 * 1024 * 8;
  const seconds = totalBits / (linkSpeedMbps * 1_000_000);
  if (seconds < 1) return '< 1s';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return `${m}m ${s}s`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}
