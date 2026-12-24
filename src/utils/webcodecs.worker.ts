/// <reference lib="webworker" />

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import type { ConversionAudioOptions, VideoCodec } from 'mediabunny';
import type { CompressionPlan } from './compression-plan';
import {
  computeEvenScaledDimensions,
  mapAudioEncoderToWebCodecsCodec,
  mapFamilyToWebCodecsVideoCodec,
} from './webcodecs-plan';

export interface WebCodecsWorkerStartMessage {
  type: 'start';
  jobId: number;
  file: File;
  plan: CompressionPlan;
}

export interface WebCodecsWorkerCancelMessage {
  type: 'cancel';
  jobId: number;
}

export type WebCodecsWorkerInbound =
  | WebCodecsWorkerStartMessage
  | WebCodecsWorkerCancelMessage;

export type WebCodecsWorkerOutbound =
  | {
      type: 'progress';
      jobId: number;
      percent: number;
      detail?: string;
    }
  | {
      type: 'log';
      jobId: number;
      line: string;
    }
  | {
      type: 'fallback';
      jobId: number;
      reason: string;
    }
  | {
      type: 'done';
      jobId: number;
      buffer: ArrayBuffer;
      accelerationMode: 'webcodecs-gpu' | 'webcodecs-native';
      usedAudioCodec: string;
    }
  | {
      type: 'cancelled';
      jobId: number;
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

let activeJobId: number | null = null;
let activeConversion: Conversion | null = null;

function post(msg: WebCodecsWorkerOutbound, transfer?: Transferable[]) {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
}

function log(jobId: number, line: string) {
  post({ type: 'log', jobId, line });
}

async function runJob(jobId: number, file: File, plan: CompressionPlan): Promise<void> {
  activeJobId = jobId;
  activeConversion = null;

  const videoCodec: VideoCodec | null = mapFamilyToWebCodecsVideoCodec(plan.codec.family);
  if (!videoCodec) {
    post({
      type: 'fallback',
      jobId,
      reason: `Codec ${plan.codec.label} is not supported by WebCodecs.`,
    });
    return;
  }

  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
    post({
      type: 'fallback',
      jobId,
      reason: 'WebCodecs VideoEncoder/VideoDecoder is unavailable in this Worker.',
    });
    return;
  }

  let input: Input | null = null;

  try {
    log(jobId, `[WebCodecs] Opening ${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MiB)`);
    post({ type: 'progress', jobId, percent: 1, detail: 'Inspecting input tracks...' });

    input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(file),
    });

    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      post({
        type: 'fallback',
        jobId,
        reason: 'No video track detected by WebCodecs demuxer.',
      });
      return;
    }

    const decodableVideo = await videoTrack.canDecode();
    if (!decodableVideo) {
      post({
        type: 'fallback',
        jobId,
        reason: `Browser WebCodecs cannot decode source video codec (${videoTrack.codec ?? 'unknown'}).`,
      });
      return;
    }

    const srcW = videoTrack.displayWidth || 0;
    const srcH = videoTrack.displayHeight || 0;
    const scaled = computeEvenScaledDimensions(
      videoTrack.displayWidth,
      videoTrack.displayHeight,
      plan.maxHeight
    );
    const outW = scaled.width ?? videoTrack.displayWidth;
    const outH = scaled.height ?? videoTrack.displayHeight;

    // WebCodecs hardware encoders typically require even width and height.
    const needsEvenFix = (outW > 0 && outW % 2 !== 0) || (outH > 0 && outH % 2 !== 0);
    const finalW = needsEvenFix ? Math.max(2, Math.floor(outW / 2) * 2) : scaled.width;
    const finalH = needsEvenFix ? Math.max(2, Math.floor(outH / 2) * 2) : scaled.height;

    const targetVideoBps = Math.max(50_000, Math.round(plan.videoBitrateKbps * 1000));
    const videoQuality = new Quality({
      bitrate: targetVideoBps,
      bitrateMode: 'variable',
    });

    const checkW = finalW ?? (srcW > 0 ? srcW : 1280);
    const checkH = finalH ?? (srcH > 0 ? srcH : 720);

    let hardwareAcceleration: 'prefer-hardware' | 'no-preference' = 'prefer-hardware';
    let accelerationMode: 'webcodecs-gpu' | 'webcodecs-native' = 'webcodecs-gpu';

    const gpuSupported = await canEncodeVideo(videoCodec, {
      width: checkW,
      height: checkH,
      quality: videoQuality,
      hardwareAcceleration: 'prefer-hardware',
    });

    if (gpuSupported) {
      hardwareAcceleration = 'prefer-hardware';
      accelerationMode = 'webcodecs-gpu';
      log(
        jobId,
        `[WebCodecs] GPU hardware encoder ready (${videoCodec}, ${checkW}x${checkH}, ${plan.videoBitrateKbps} kbps)`
      );
    } else {
      const nativeSupported = await canEncodeVideo(videoCodec, {
        width: checkW,
        height: checkH,
        quality: videoQuality,
        hardwareAcceleration: 'no-preference',
      });
      if (!nativeSupported) {
        post({
          type: 'fallback',
          jobId,
          reason: `Browser WebCodecs does not support encoding ${videoCodec} at ${checkW}x${checkH}.`,
        });
        return;
      }
      hardwareAcceleration = 'no-preference';
      accelerationMode = 'webcodecs-native';
      log(
        jobId,
        `[WebCodecs] Native browser encoder ready (${videoCodec}, ${checkW}x${checkH}, ${plan.videoBitrateKbps} kbps)`
      );
    }

    // Configure audio handling cleanly to protect both target size and playback compatibility.
    const audioTrack = await input.getPrimaryAudioTrack();
    let audioOptions: ConversionAudioOptions = { discard: true };
    let usedAudioCodec = 'none';

    if (plan.includeAudio && plan.effectiveAudioBitrateKbps > 0 && audioTrack) {
      const desiredAudioCodec = mapAudioEncoderToWebCodecsCodec(plan.codec.audioEncoder);
      const targetAudioBps = Math.round(plan.effectiveAudioBitrateKbps * 1000);
      const audioQuality = new Quality({ bitrate: targetAudioBps });

      const canEncodeDesiredAudio = await canEncodeAudio(desiredAudioCodec, {
        numberOfChannels: audioTrack.numberOfChannels || 2,
        sampleRate: desiredAudioCodec === 'opus' ? 48000 : audioTrack.sampleRate || 48000,
        quality: audioQuality,
      });

      if (canEncodeDesiredAudio && (await audioTrack.canDecode())) {
        audioOptions = {
          codec: desiredAudioCodec,
          quality: audioQuality,
          forceTranscode: true,
          ...(desiredAudioCodec === 'opus' ? { sampleRate: 48000 } : {}),
        };
        usedAudioCodec = desiredAudioCodec;
        log(jobId, `[WebCodecs] Audio encoder: ${desiredAudioCodec} @ ${plan.effectiveAudioBitrateKbps} kbps`);
      } else if (audioTrack.codec === desiredAudioCodec) {
        // If browser lacks native AAC AudioEncoder (common on Linux Chromium) and input is already AAC,
        // stream-copy only when its bitrate fits inside the planned audio budget.
        let copyFitsBudget = false;
        try {
          const stats = await audioTrack.computePacketStats(40);
          const sourceAudioKbps = (stats.averageBitrate || 0) / 1000;
          if (sourceAudioKbps > 0 && sourceAudioKbps <= plan.effectiveAudioBitrateKbps * 1.15) {
            copyFitsBudget = true;
            log(
              jobId,
              `[WebCodecs] Audio stream copy (${desiredAudioCodec}, ~${Math.round(sourceAudioKbps)} kbps)`
            );
          }
        } catch {
          copyFitsBudget = false;
        }

        if (copyFitsBudget) {
          audioOptions = { codec: desiredAudioCodec };
          usedAudioCodec = `${desiredAudioCodec} (copy)`;
        } else {
          post({
            type: 'fallback',
            jobId,
            reason: `Browser WebCodecs cannot re-encode audio to ${desiredAudioCodec} at ${plan.effectiveAudioBitrateKbps} kbps.`,
          });
          return;
        }
      } else {
        post({
          type: 'fallback',
          jobId,
          reason: `Browser WebCodecs cannot encode audio track to ${desiredAudioCodec}.`,
        });
        return;
      }
    } else {
      log(jobId, '[WebCodecs] Audio: disabled or no input audio track');
    }

    const target = new BufferTarget();
    const format =
      plan.codec.containerExt === 'webm'
        ? new WebMOutputFormat()
        : new Mp4OutputFormat({ fastStart: 'in-memory' });
    const output = new Output({ format, target });

    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: {
        codec: videoCodec,
        quality: videoQuality,
        hardwareAcceleration,
        forceTranscode: true,
        ...(finalW ? { width: finalW } : {}),
        ...(finalH ? { height: finalH } : {}),
      },
      audio: audioOptions,
    });

    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks
        .map((d) => `${d.track.type}:${d.reason}`)
        .join(', ');
      post({
        type: 'fallback',
        jobId,
        reason: `WebCodecs conversion plan invalid (${reasons || 'unsupported track configuration'}).`,
      });
      return;
    }

    const unexpectedDiscard = conversion.discardedTracks.find(
      (d) =>
        d.reason !== 'discarded_by_user' &&
        (d.track.type === 'video' || (d.track.type === 'audio' && plan.includeAudio && plan.effectiveAudioBitrateKbps > 0))
    );
    if (unexpectedDiscard) {
      post({
        type: 'fallback',
        jobId,
        reason: `WebCodecs could not include ${unexpectedDiscard.track.type} track (${unexpectedDiscard.reason}).`,
      });
      return;
    }

    activeConversion = conversion;

    let lastProgressSent = 0;
    let lastLogPercent = -10;
    conversion.onProgress = (progress, processedTime) => {
      if (activeJobId !== jobId) return;
      const pct = Math.max(0, Math.min(99, progress * 100));
      const now = Date.now();
      if (now - lastProgressSent >= 80 || pct >= 99) {
        lastProgressSent = now;
        post({
          type: 'progress',
          jobId,
          percent: pct,
          detail:
            accelerationMode === 'webcodecs-gpu'
              ? 'Hardware GPU encoding (WebCodecs)...'
              : 'Native WebCodecs encoding...',
        });
      }
      const roundedStep = Math.floor(pct / 10) * 10;
      if (roundedStep >= lastLogPercent + 10) {
        lastLogPercent = roundedStep;
        log(
          jobId,
          `[WebCodecs] Progress ${Math.round(pct)}% (t=${processedTime.toFixed(2)}s / ${plan.durationSec.toFixed(2)}s)`
        );
      }
    };

    log(jobId, `[WebCodecs] Starting 1-pass ABR encode (${plan.codec.containerExt.toUpperCase()})...`);
    await conversion.execute();

    if (activeJobId !== jobId) {
      post({ type: 'cancelled', jobId });
      return;
    }

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      post({
        type: 'fallback',
        jobId,
        reason: 'WebCodecs produced an empty output buffer.',
      });
      return;
    }

    log(
      jobId,
      `[WebCodecs] Muxed output ready: ${(buffer.byteLength / 1024).toFixed(1)} KiB`
    );

    post(
      {
        type: 'done',
        jobId,
        buffer,
        accelerationMode,
        usedAudioCodec,
      },
      [buffer]
    );
  } catch (err) {
    if (err instanceof ConversionCanceledError || activeJobId !== jobId) {
      post({ type: 'cancelled', jobId });
      return;
    }
    // Any runtime codec/demux/mux issue cleanly falls back to FFmpeg.wasm instead of failing the user.
    const msg = err instanceof Error ? err.message : 'Unexpected WebCodecs encoding error.';
    log(jobId, `[WebCodecs] Fallback triggered: ${msg}`);
    post({
      type: 'fallback',
      jobId,
      reason: msg,
    });
  } finally {
    activeConversion = null;
    if (activeJobId === jobId) {
      activeJobId = null;
    }
    try {
      input?.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
}

self.addEventListener('message', (event: MessageEvent<WebCodecsWorkerInbound>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'cancel') {
    if (activeJobId === msg.jobId) {
      activeJobId = null;
      void activeConversion?.cancel();
    }
    return;
  }

  if (msg.type === 'start') {
    void runJob(msg.jobId, msg.file, msg.plan);
  }
});
