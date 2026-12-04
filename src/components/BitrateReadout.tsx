import { useState } from 'react';
import { AlertTriangle, Check, Copy, Terminal } from 'lucide-react';
import {
  BitrateInput,
  BitrateResult,
  formatBitrate,
  formatDuration,
  formatStorageSize,
  formatTransferTime,
} from '../utils/bitrate';

interface BitrateReadoutProps {
  input: BitrateInput;
  result: BitrateResult;
}

const LINK_SPEEDS = [
  { label: '10 Mbps (Mobile/DSL)', mbps: 10 },
  { label: '50 Mbps (Cable Up)', mbps: 50 },
  { label: '100 Mbps (Fast Ethernet)', mbps: 100 },
  { label: '1 Gbps (Fiber / LAN)', mbps: 1000 },
  { label: '10 Gbps (Studio SAN)', mbps: 10000 },
];

export function BitrateReadout({ input, result }: BitrateReadoutProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyCommand = async () => {
    if (!result.ffmpegCommand) return;
    try {
      await navigator.clipboard.writeText(result.ffmpegCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  if (!result.valid) {
    return (
      <section
        aria-label="Calculation validation error"
        role="alert"
        className="bg-white dark:bg-[#111827] border border-rose-300 dark:border-rose-800/80 rounded-xl p-6 sm:p-8"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Invalid Encoding Configuration
            </h2>
            <p className="text-sm text-rose-700 dark:text-rose-300 leading-relaxed">
              {result.error}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
              Adjust resolution, framerate, duration, or file size budget in the left control column to restore calculation.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const videoFormatted = formatBitrate(result.videoBitrateMbps);
  const totalFormatted = formatBitrate(result.totalBitrateMbps);
  const rawFormatted = formatBitrate(result.uncompressedMbps);
  const minFormatted = formatBitrate(result.minVideoBitrateMbps);
  const maxFormatted = formatBitrate(result.maxVideoBitrateMbps);
  const totalSize = formatStorageSize(result.fileSizeMB);
  const perMinSize = formatStorageSize(result.mbPerMinute);
  const perHourSize = formatStorageSize(result.gbPerHour * 1024);

  const qualityToneClass =
    result.quality.tone === 'emerald'
      ? 'text-emerald-700 dark:text-emerald-400'
      : result.quality.tone === 'blue'
      ? 'text-blue-700 dark:text-blue-400'
      : result.quality.tone === 'amber'
      ? 'text-amber-700 dark:text-amber-400'
      : 'text-rose-700 dark:text-rose-400';

  const qualitySymbol =
    result.quality.tone === 'emerald' || result.quality.tone === 'blue'
      ? 'Nominal:'
      : result.quality.tone === 'amber'
      ? 'Caution:'
      : 'Warning:';

  return (
    <section
      aria-label="Calculated bitrate results"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800"
    >
      {/* Hero Primary Bitrate Focal Anchor */}
      <div className="p-6 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              {result.codecName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {input.width} x {input.height}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{input.fps} fps</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">
              {input.bitDepth}-bit {input.chroma}
              {input.hdr ? ' HDR' : ''}
            </span>
          </div>
          <span className="font-mono text-slate-500 dark:text-slate-400">
            {input.mode === 'estimate' ? 'Estimated Target' : 'Solved from Size Budget'}
          </span>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-6 items-end">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              {input.mode === 'estimate' ? 'Recommended Video Bitrate' : 'Maximum Video Bitrate'}
            </p>
            <div className="flex items-baseline gap-2.5 flex-wrap">
              <span
                data-testid="primary-video-bitrate"
                className="text-4xl sm:text-5xl font-mono font-semibold tracking-tight tabular-nums text-slate-900 dark:text-slate-50"
              >
                {videoFormatted.value}
              </span>
              <span className="text-base font-mono font-medium text-slate-500 dark:text-slate-400">
                {videoFormatted.unit}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 ml-1">
                ({Math.round(result.videoBitrateKbps).toLocaleString('en-US')} kbps)
              </span>
            </div>

            {result.scalingModel !== 'uncompressed' && (
              <p className="mt-2.5 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                Practical VBR range: {minFormatted.value} {minFormatted.unit} - {maxFormatted.value}{' '}
                {maxFormatted.unit}
              </p>
            )}
          </div>

          <div className="xl:text-right space-y-1">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total Muxed Stream (Video + Audio + Overhead)
            </p>
            <div className="flex items-baseline xl:justify-end gap-2">
              <span
                data-testid="total-stream-bitrate"
                className="text-2xl font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400"
              >
                {totalFormatted.value}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {totalFormatted.unit}
              </span>
            </div>
            <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Audio {(result.audioBitrateMbps * 1000).toFixed(0)} kbps · Overhead{' '}
              {(result.containerOverheadMbps * 1000).toFixed(0)} kbps
            </p>
          </div>
        </div>

        {/* Semantic quality assessment (text-first, non-hue-only) */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-baseline gap-1.5 sm:gap-2.5 text-xs">
          <span className={`font-semibold whitespace-nowrap ${qualityToneClass}`}>
            {qualitySymbol} {result.quality.tier}
          </span>
          <span className="text-slate-600 dark:text-slate-400">{result.quality.detail}</span>
        </div>
      </div>

      {/* 4-Column Quantitative KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Estimated File Size ({formatDuration(input.durationSeconds)})
          </p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span
              data-testid="estimated-file-size"
              className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100"
            >
              {totalSize.value}
            </span>
            <span className="text-xs font-mono text-slate-500">{totalSize.unit}</span>
          </div>
          <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {perMinSize.value} {perMinSize.unit}/min · {perHourSize.value} {perHourSize.unit}/hr
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Bits Per Pixel (BPP)</p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span
              data-testid="bpp-readout"
              className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100"
            >
              {result.bpp.toFixed(4)}
            </span>
            <span className="text-xs font-mono text-slate-500">bpp</span>
          </div>
          <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {(result.pixelsPerSecond / 1_000_000).toFixed(1)} Mpx/sec throughput
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Raw Uncompressed Rate</p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {rawFormatted.value}
            </span>
            <span className="text-xs font-mono text-slate-500">{rawFormatted.unit}</span>
          </div>
          <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Exact {input.bitDepth}-bit {input.chroma} stream
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Compression Ratio</p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {result.compressionRatio >= 100
                ? Math.round(result.compressionRatio).toLocaleString('en-US')
                : result.compressionRatio.toFixed(1)}
              :1
            </span>
          </div>
          <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {((1 - 1 / Math.max(1, result.compressionRatio)) * 100).toFixed(2)}% size reduction
          </p>
        </div>
      </div>

      {/* Transfer Time Estimator */}
      <div className="p-5 sm:p-6 space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Transfer & Upload Time Estimates ({totalSize.value} {totalSize.unit})
          </h3>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Sustained throughput
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {LINK_SPEEDS.map((link) => (
            <div
              key={link.label}
              className="py-2 px-3 bg-slate-50 dark:bg-slate-900/70 rounded-lg border border-slate-200/80 dark:border-slate-800"
            >
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {link.label}
              </p>
              <p className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatTransferTime(result.fileSizeMB, link.mbps)}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* FFmpeg Command Generator */}
      <div className="p-5 sm:p-6 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <Terminal className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>FFmpeg Reference Command</span>
          </div>
          <button
            type="button"
            onClick={handleCopyCommand}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy Command
              </>
            )}
          </button>
        </div>

        <pre
          data-testid="ffmpeg-command"
          className="p-3.5 text-xs font-mono text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-lg whitespace-pre-wrap break-words leading-relaxed"
        >
          <code>{result.ffmpegCommand}</code>
        </pre>
      </div>
    </section>
  );
}
