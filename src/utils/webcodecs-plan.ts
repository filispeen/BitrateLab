import type { AudioCodec, VideoCodec } from 'mediabunny';
import type { BrowserCodecKey, CompressionPlan, MaxHeightOption } from './compression-plan';

export type EngineMode = 'auto' | 'webcodecs' | 'ffmpeg';

export type ExecutedEngine =
  | 'webcodecs-gpu'
  | 'webcodecs-native'
  | 'ffmpeg-mt'
  | 'ffmpeg-st';

export interface WebCodecsEligibility {
  eligible: boolean;
  videoCodec: VideoCodec | null;
  audioCodec: AudioCodec;
  reason?: string;
}

/**
 * Maps BitrateLab's normalized browser codec family to a Mediabunny / WebCodecs video codec token.
 */
export function mapFamilyToWebCodecsVideoCodec(family: BrowserCodecKey): VideoCodec | null {
  switch (family) {
    case 'h264':
      return 'avc';
    case 'h265':
      return 'hevc';
    case 'vp9':
      return 'vp9';
    case 'av1':
      return 'av1';
    case 'vp8':
      return 'vp8';
    default:
      return null;
  }
}

/**
 * Maps container audio encoder name to a Mediabunny / WebCodecs audio codec token.
 */
export function mapAudioEncoderToWebCodecsCodec(audioEncoder: 'aac' | 'libopus'): AudioCodec {
  return audioEncoder === 'libopus' ? 'opus' : 'aac';
}

/**
 * Computes even target dimensions when downscaling with maxHeight.
 * Never upscales when the source height is already <= maxHeight.
 */
export function computeEvenScaledDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxHeight: MaxHeightOption
): { width?: number; height?: number } {
  if (!maxHeight || !Number.isFinite(sourceHeight) || sourceHeight <= 0) {
    return {};
  }

  if (sourceHeight <= maxHeight) {
    return {};
  }

  const targetHeight = Math.max(2, Math.floor(maxHeight / 2) * 2);
  if (!Number.isFinite(sourceWidth) || sourceWidth <= 0) {
    return { height: targetHeight };
  }

  const scaledWidth = Math.round((sourceWidth * targetHeight) / sourceHeight);
  const evenWidth = Math.max(2, Math.round(scaledWidth / 2) * 2);
  return { width: evenWidth, height: targetHeight };
}

/**
 * Pure check for whether a compression plan should attempt the WebCodecs fast path
 * before falling back to FFmpeg.wasm.
 */
export function evaluateWebCodecsEligibility(
  plan: CompressionPlan,
  engineMode: EngineMode,
  hasWebCodecsApi: boolean
): WebCodecsEligibility {
  const videoCodec = mapFamilyToWebCodecsVideoCodec(plan.codec.family);
  const audioCodec = mapAudioEncoderToWebCodecsCodec(plan.codec.audioEncoder);

  if (engineMode === 'ffmpeg') {
    return {
      eligible: false,
      videoCodec,
      audioCodec,
      reason: 'FFmpeg.wasm engine selected.',
    };
  }

  if (!hasWebCodecsApi) {
    return {
      eligible: false,
      videoCodec,
      audioCodec,
      reason: 'WebCodecs API is not available in this browser.',
    };
  }

  if (plan.passMode === '2pass') {
    return {
      eligible: false,
      videoCodec,
      audioCodec,
      reason: '2-pass target-size mode requires FFmpeg.wasm.',
    };
  }

  if (!videoCodec) {
    return {
      eligible: false,
      videoCodec: null,
      audioCodec,
      reason: `Codec ${plan.codec.label} is not supported by WebCodecs.`,
    };
  }

  return {
    eligible: true,
    videoCodec,
    audioCodec,
  };
}

/**
 * Pure check for whether a job whose requested encoder is absent in FFmpeg.wasm
 * can fall back to WebCodecs instead of failing immediately.
 */
export function canFallbackToWebCodecsForMissingFfmpegCodec(
  plan: CompressionPlan,
  hasWebCodecsApi: boolean,
  alreadyAttemptedWebCodecs: boolean
): boolean {
  if (alreadyAttemptedWebCodecs || !hasWebCodecsApi) {
    return false;
  }
  return mapFamilyToWebCodecsVideoCodec(plan.codec.family) !== null;
}

/**
 * Human-readable label for the executed acceleration engine.
 */
export function formatExecutedEngineLabel(engine: ExecutedEngine): string {
  switch (engine) {
    case 'webcodecs-gpu':
      return 'WebCodecs GPU';
    case 'webcodecs-native':
      return 'WebCodecs Native';
    case 'ffmpeg-mt':
      return 'FFmpeg.wasm (multi-thread)';
    case 'ffmpeg-st':
      return 'FFmpeg.wasm (single-thread)';
  }
}
