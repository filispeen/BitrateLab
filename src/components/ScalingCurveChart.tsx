import { useState } from 'react';
import { ScalingPoint, formatBitrate } from '../utils/bitrate';

interface ScalingCurveChartProps {
  points: ScalingPoint[];
  activeCodecId: string;
  activeCodecName: string;
  activeFps: number;
  width: number;
  height: number;
  onSelectFps: (fps: number) => void;
}

export function ScalingCurveChart({
  points,
  activeCodecId,
  activeCodecName,
  activeFps,
  width,
  height,
  onSelectFps,
}: ScalingCurveChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (points.length === 0) return null;

  const isH264Active = activeCodecId === 'h264';
  const chartW = 720;
  const chartH = 260;
  const pad = { top: 24, right: 28, bottom: 38, left: 68 };
  const plotW = chartW - pad.left - pad.right;
  const plotH = chartH - pad.top - pad.bottom;

  const minFps = points[0].fps;
  const maxFps = points[points.length - 1].fps;
  const rawMaxMbps = points.reduce(
    (acc, p) => Math.max(acc, p.activeMbps, isH264Active ? 0 : p.h264Mbps),
    1
  );
  // Clean ceiling rounded up
  const maxY = rawMaxMbps * 1.12;

  const xScale = (fps: number) =>
    pad.left + ((fps - minFps) / Math.max(1, maxFps - minFps)) * plotW;
  const yScale = (mbps: number) =>
    pad.top + plotH - (mbps / Math.max(0.01, maxY)) * plotH;

  const activePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xScale(p.fps).toFixed(1)} ${yScale(p.activeMbps).toFixed(1)}`)
    .join(' ');

  const h264Path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xScale(p.fps).toFixed(1)} ${yScale(p.h264Mbps).toFixed(1)}`)
    .join(' ');

  const areaPath = `${activePath} L ${xScale(points[points.length - 1].fps).toFixed(1)} ${(
    pad.top + plotH
  ).toFixed(1)} L ${xScale(points[0].fps).toFixed(1)} ${(pad.top + plotH).toFixed(1)} Z`;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * maxY);
  const xTicks = [24, 60, 120, 180, 240];

  const activeIndex = points.findIndex((p) => Math.abs(p.fps - activeFps) < 0.5);
  const inspected = hoveredIndex !== null ? points[hoveredIndex] : activeIndex >= 0 ? points[activeIndex] : points[2];

  const inspectedActive = formatBitrate(inspected.activeMbps);
  const inspectedH264 = formatBitrate(inspected.h264Mbps);

  return (
    <section
      id="scaling-curve"
      aria-labelledby="scaling-curve-heading"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
        <div>
          <h2
            id="scaling-curve-heading"
            className="text-base font-semibold text-slate-900 dark:text-slate-100"
          >
            Framerate Scaling Curve
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Required bitrate from 15 fps to 240 fps at{' '}
            <span className="font-mono tabular-nums">
              {width} x {height}
            </span>
            . Click any point to apply that framerate.
          </p>
        </div>

        {/* Clean legend */}
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="w-3.5 h-0.5 bg-blue-600 dark:bg-blue-400 inline-block" aria-hidden="true" />
            <span>{activeCodecName}</span>
          </span>
          {!isH264Active && (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                className="w-3.5 h-0.5 border-t-2 border-dashed border-slate-400 dark:border-slate-500 inline-block"
                aria-hidden="true"
              />
              <span>H.264 Baseline</span>
            </span>
          )}
        </div>
      </div>

      {/* Live probe readout strip */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums py-2 px-3 bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 rounded-lg">
        <span className="text-slate-500 dark:text-slate-400">
          Probe: <strong className="text-slate-900 dark:text-slate-100">{inspected.fps} fps</strong>
        </span>
        <span className="text-blue-700 dark:text-blue-400">
          {activeCodecName}: <strong>{inspectedActive.value} {inspectedActive.unit}</strong>
        </span>
        {!isH264Active && (
          <span className="text-slate-600 dark:text-slate-400">
            H.264 Baseline: {inspectedH264.value} {inspectedH264.unit}
          </span>
        )}
        <span className="text-slate-500 dark:text-slate-400">
          BPP: {inspected.bpp.toFixed(4)}
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${chartW} ${chartH}`}
          role="img"
          aria-label={`Bitrate scaling curve for ${activeCodecName} compared against H.264 from 15 to 240 frames per second`}
          className="w-full h-auto min-w-[480px] select-none"
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <defs>
            <linearGradient id="bitrateAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2563EB" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#2563EB" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines & Y-axis Labels */}
          {yTicks.map((val, idx) => {
            const y = yScale(val);
            const fmt = formatBitrate(val);
            return (
              <g key={idx}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={chartW - pad.right}
                  y2={y}
                  className="stroke-slate-200 dark:stroke-slate-800"
                  strokeWidth="1"
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-500 dark:fill-slate-400 font-mono text-[10px]"
                >
                  {idx === 0 ? '0' : `${fmt.value} ${fmt.unit}`}
                </text>
              </g>
            );
          })}

          {/* X-axis Labels */}
          {xTicks.map((fpsVal) => {
            const x = xScale(fpsVal);
            return (
              <g key={fpsVal}>
                <line
                  x1={x}
                  y1={pad.top}
                  x2={x}
                  y2={pad.top + plotH}
                  className="stroke-slate-100 dark:stroke-slate-800/60"
                  strokeWidth="1"
                />
                <text
                  x={x}
                  y={chartH - 12}
                  textAnchor="middle"
                  className="fill-slate-500 dark:fill-slate-400 font-mono text-[10px]"
                >
                  {fpsVal} fps
                </text>
              </g>
            );
          })}

          {/* Area under active codec */}
          <path d={areaPath} fill="url(#bitrateAreaFill)" />

          {/* H.264 Baseline Curve (dashed) */}
          {!isH264Active && (
            <path
              d={h264Path}
              fill="none"
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth="1.75"
              strokeDasharray="5 4"
            />
          )}

          {/* Active Codec Curve (solid) */}
          <path
            d={activePath}
            fill="none"
            className="stroke-blue-600 dark:stroke-blue-400"
            strokeWidth="2.5"
          />

          {/* Crosshair vertical indicator for inspected point */}
          <line
            x1={xScale(inspected.fps)}
            y1={pad.top}
            x2={xScale(inspected.fps)}
            y2={pad.top + plotH}
            className="stroke-blue-500/50 dark:stroke-blue-400/50"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Interactive nodes */}
          {points.map((p, idx) => {
            const cx = xScale(p.fps);
            const cy = yScale(p.activeMbps);
            const isSelected = Math.abs(p.fps - activeFps) < 0.5;
            const isHovered = hoveredIndex === idx;

            return (
              <g key={p.fps}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSelected || isHovered ? 5 : 3.2}
                  className={
                    isSelected
                      ? 'fill-blue-600 stroke-white dark:stroke-[#111827]'
                      : isHovered
                      ? 'fill-blue-500 stroke-white dark:stroke-[#111827]'
                      : 'fill-white dark:fill-[#111827] stroke-blue-600 dark:stroke-blue-400'
                  }
                  strokeWidth="2"
                />
                {/* Larger invisible hit target for effortless clicking/hovering */}
                <circle
                  cx={cx}
                  cy={cy}
                  r="14"
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIndex(idx)}
                  onClick={() => onSelectFps(p.fps)}
                >
                  <title>{`Set framerate to ${p.fps} fps (${formatBitrate(p.activeMbps).value} ${formatBitrate(p.activeMbps).unit})`}</title>
                </circle>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
