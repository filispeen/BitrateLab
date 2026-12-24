import type { CompressionPlan } from './compression-plan';
import type { WebCodecsWorkerOutbound } from './webcodecs.worker';

export class WebCodecsFallbackError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = 'WebCodecsFallbackError';
    this.reason = reason;
  }
}

export class WebCodecsCancelledError extends Error {
  constructor(message = 'Compression cancelled by user.') {
    super(message);
    this.name = 'WebCodecsCancelledError';
  }
}

export interface WebCodecsRunOutput {
  blob: Blob;
  accelerationMode: 'webcodecs-gpu' | 'webcodecs-native';
  usedAudioCodec: string;
}

export interface WebCodecsRunner {
  isAvailable(): boolean;
  run(options: {
    jobId: number;
    file: File;
    plan: CompressionPlan;
    onProgress?: (percent: number, detail?: string) => void;
    onLog?: (line: string) => void;
  }): Promise<WebCodecsRunOutput>;
  cancel(): void;
}

/**
 * Checks whether the current browser environment exposes the WebCodecs API and Web Workers.
 */
export function hasWebCodecsSupport(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder === 'function' &&
    typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === 'function' &&
    typeof Worker !== 'undefined'
  );
}

/**
 * Main-thread controller for the dedicated WebCodecs Worker.
 * Spawns the worker lazily per job and terminates it deterministically on completion or cancel.
 */
export class BrowserWebCodecsRunner implements WebCodecsRunner {
  private worker: Worker | null = null;
  private activeJobId: number | null = null;
  private rejectActive: ((err: Error) => void) | null = null;

  isAvailable(): boolean {
    return hasWebCodecsSupport();
  }

  cancel(): void {
    const worker = this.worker;
    const jobId = this.activeJobId;
    const reject = this.rejectActive;

    this.worker = null;
    this.activeJobId = null;
    this.rejectActive = null;

    if (worker) {
      try {
        if (jobId !== null) {
          worker.postMessage({ type: 'cancel', jobId });
        }
      } catch {
        // Ignore postMessage failure on terminating worker
      }
      try {
        worker.terminate();
      } catch {
        // Ignore termination failure
      }
    }

    if (reject) {
      reject(new WebCodecsCancelledError());
    }
  }

  run(options: {
    jobId: number;
    file: File;
    plan: CompressionPlan;
    onProgress?: (percent: number, detail?: string) => void;
    onLog?: (line: string) => void;
  }): Promise<WebCodecsRunOutput> {
    if (!this.isAvailable()) {
      return Promise.reject(
        new WebCodecsFallbackError('WebCodecs API is not available in this browser.')
      );
    }

    const { jobId, file, plan, onProgress, onLog } = options;

    return new Promise<WebCodecsRunOutput>((resolve, reject) => {
      let settled = false;
      let worker: Worker;

      const cleanup = () => {
        if (this.worker === worker) {
          this.worker = null;
        }
        if (this.activeJobId === jobId) {
          this.activeJobId = null;
          this.rejectActive = null;
        }
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      };

      const finishResolve = (value: WebCodecsRunOutput) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      try {
        worker = new Worker(new URL('./webcodecs.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        const reason =
          err instanceof Error ? err.message : 'Could not initialize WebCodecs Worker.';
        reject(new WebCodecsFallbackError(reason));
        return;
      }

      this.worker = worker;
      this.activeJobId = jobId;
      this.rejectActive = finishReject;

      worker.addEventListener('message', (event: MessageEvent<WebCodecsWorkerOutbound>) => {
        const msg = event.data;
        if (!msg || msg.jobId !== jobId) return;

        switch (msg.type) {
          case 'progress':
            onProgress?.(msg.percent, msg.detail);
            break;
          case 'log':
            onLog?.(msg.line);
            break;
          case 'fallback':
            finishReject(new WebCodecsFallbackError(msg.reason));
            break;
          case 'cancelled':
            finishReject(new WebCodecsCancelledError());
            break;
          case 'error':
            finishReject(new WebCodecsFallbackError(msg.message));
            break;
          case 'done': {
            const blob = new Blob([msg.buffer], { type: plan.codec.mimeType });
            finishResolve({
              blob,
              accelerationMode: msg.accelerationMode,
              usedAudioCodec: msg.usedAudioCodec,
            });
            break;
          }
        }
      });

      worker.addEventListener('error', (event) => {
        finishReject(
          new WebCodecsFallbackError(event.message || 'WebCodecs Worker crashed.')
        );
      });

      worker.postMessage({
        type: 'start',
        jobId,
        file,
        plan,
      });
    });
  }
}
