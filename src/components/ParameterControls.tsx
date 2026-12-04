import { ArrowLeftRight, Lock, Unlock } from 'lucide-react';
import {
  AUDIO_PRESETS,
  BitDepth,
  ChromaSubsampling,
  CONTAINER_PRESETS,
  FRAMERATE_PRESETS,
  MOTION_PRESETS,
  RESOLUTION_PRESETS,
  VIDEO_CODECS,
  getCodecById,
} from '../utils/codecs';
import { BitrateInput, CustomCodecConfig, formatAspectRatio } from '../utils/bitrate';

interface ParameterControlsProps {
  input: BitrateInput;
  aspectLocked: boolean;
  targetSizeUnit: 'MB' | 'GB';
  onChange: (patch: Partial<BitrateInput>) => void;
  onCustomCodecChange: (patch: Partial<CustomCodecConfig>) => void;
  onSelectCodec: (codecId: string) => void;
  onToggleAspectLock: () => void;
  onSwapDimensions: () => void;
  onTargetSizeUnitChange: (unit: 'MB' | 'GB') => void;
}

const QUICK_CODECS = [
  { id: 'h264', label: 'H.264' },
  { id: 'h265', label: 'H.265' },
  { id: 'av1', label: 'AV1' },
  { id: 'vp9', label: 'VP9' },
  { id: 'prores_422', label: 'ProRes 422' },
  { id: 'custom', label: 'Custom' },
];

const QUICK_RESOLUTIONS = ['720p', '1080p', '1440p', '4k_uhd', '8k_uhd', 'vertical_1080'];

const QUICK_DURATIONS = [
  { label: '1m', seconds: 60 },
  { label: '10m', seconds: 600 },
  { label: '30m', seconds: 1800 },
  { label: '1h', seconds: 3600 },
  { label: '2h', seconds: 7200 },
  { label: '8h', seconds: 28800 },
];

const BIT_DEPTHS: BitDepth[] = [8, 10, 12, 16];
const CHROMA_OPTIONS: ChromaSubsampling[] = ['4:2:0', '4:2:2', '4:4:4', '4:4:4:4'];

export function ParameterControls({
  input,
  aspectLocked,
  targetSizeUnit,
  onChange,
  onCustomCodecChange,
  onSelectCodec,
  onToggleAspectLock,
  onSwapDimensions,
  onTargetSizeUnitChange,
}: ParameterControlsProps) {
  const activeSpec = input.codecId === 'custom' ? null : getCodecById(input.codecId);
  const deliveryCodecs = VIDEO_CODECS.filter((c) => c.category === 'delivery');
  const mezzanineCodecs = VIDEO_CODECS.filter((c) => c.category === 'mezzanine');
  const losslessCodecs = VIDEO_CODECS.filter(
    (c) => c.category === 'lossless' || c.category === 'uncompressed'
  );

  const hours = Math.floor(Math.max(0, input.durationSeconds) / 3600);
  const minutes = Math.floor((Math.max(0, input.durationSeconds) % 3600) / 60);
  const seconds = Math.round(Math.max(0, input.durationSeconds) % 60);

  const updateDuration = (h: number, m: number, s: number) => {
    const safeH = Number.isFinite(h) ? Math.max(0, Math.floor(h)) : 0;
    const safeM = Number.isFinite(m) ? Math.max(0, Math.floor(m)) : 0;
    const safeS = Number.isFinite(s) ? Math.max(0, Math.floor(s)) : 0;
    onChange({ durationSeconds: safeH * 3600 + safeM * 60 + safeS });
  };

  const handleWidthChange = (rawValue: string) => {
    const nextW = rawValue === '' ? 0 : Number(rawValue);
    if (!Number.isFinite(nextW)) return;
    if (aspectLocked && input.width > 0 && input.height > 0 && nextW > 0) {
      const ratio = input.height / input.width;
      onChange({ width: nextW, height: Math.max(16, Math.round(nextW * ratio)) });
    } else {
      onChange({ width: nextW });
    }
  };

  const handleHeightChange = (rawValue: string) => {
    const nextH = rawValue === '' ? 0 : Number(rawValue);
    if (!Number.isFinite(nextH)) return;
    if (aspectLocked && input.width > 0 && input.height > 0 && nextH > 0) {
      const ratio = input.width / input.height;
      onChange({ height: nextH, width: Math.max(16, Math.round(nextH * ratio)) });
    } else {
      onChange({ height: nextH });
    }
  };

  const displayedTargetSize =
    targetSizeUnit === 'GB'
      ? Number((input.targetFileSizeMB / 1024).toFixed(3))
      : Number(input.targetFileSizeMB.toFixed(1));

  const handleTargetSizeInput = (raw: string) => {
    const val = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(val)) return;
    onChange({ targetFileSizeMB: targetSizeUnit === 'GB' ? val * 1024 : val });
  };

  const megapixels =
    input.width > 0 && input.height > 0 ? ((input.width * input.height) / 1_000_000).toFixed(2) : '0.00';

  const matchingAudioPreset = AUDIO_PRESETS.find((a) => a.bitrateKbps === input.audioBitrateKbps);

  return (
    <section
      aria-label="Encoding parameters"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800"
    >
      {/* 1. Video Codec */}
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Video Codec
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {activeSpec ? activeSpec.standard : 'Custom profile'}
          </span>
        </div>

        {/* Quick codec buttons */}
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Quick video codec selection">
          {QUICK_CODECS.map((item) => {
            const active = input.codecId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectCodec(item.id)}
                aria-pressed={active}
                className={`px-2.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div>
          <label
            htmlFor="codec-select"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
          >
            Full Codec Catalog (18 built-in + Custom)
          </label>
          <select
            id="codec-select"
            value={input.codecId}
            onChange={(e) => onSelectCodec(e.target.value)}
            className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
          >
            <optgroup label="Delivery & Streaming (Inter-frame)">
              {deliveryCodecs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.efficiencyFactor.toFixed(2)}x H.264)
                </option>
              ))}
            </optgroup>
            <optgroup label="Mezzanine & Editing (Intra-frame)">
              {mezzanineCodecs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.referenceMbps1080p30} Mbps @ 1080p30)
                </option>
              ))}
            </optgroup>
            <optgroup label="Lossless & Uncompressed">
              {losslessCodecs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="User Defined">
              <option value="custom">Custom Codec (Define any vcodec)</option>
            </optgroup>
          </select>
        </div>

        {activeSpec ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {activeSpec.notes}
          </p>
        ) : (
          <div className="pt-2 space-y-3 border-t border-slate-200 dark:border-slate-800">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="custom-codec-name"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Custom Codec Name
                </label>
                <input
                  id="custom-codec-name"
                  type="text"
                  value={input.customCodec.name}
                  onChange={(e) => onCustomCodecChange({ name: e.target.value })}
                  placeholder="e.g. EVC Main, Theora, SVT-AV1"
                  className="w-full h-9 px-3 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="custom-ffmpeg-encoder"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  FFmpeg Encoder (-c:v)
                </label>
                <input
                  id="custom-ffmpeg-encoder"
                  type="text"
                  value={input.customCodec.ffmpegEncoder}
                  onChange={(e) => onCustomCodecChange({ ffmpegEncoder: e.target.value })}
                  placeholder="e.g. libsvtav1"
                  className="w-full h-9 px-3 text-sm font-mono bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="custom-scaling-model"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Compression Model
                </label>
                <select
                  id="custom-scaling-model"
                  value={input.customCodec.scalingModel}
                  onChange={(e) =>
                    onCustomCodecChange({
                      scalingModel: e.target.value as CustomCodecConfig['scalingModel'],
                    })
                  }
                  className="w-full h-9 px-3 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="interframe">Inter-frame (Relative to H.264)</option>
                  <option value="mezzanine">Intra-frame Mezzanine (Linear)</option>
                  <option value="uncompressed">Uncompressed Raw Math</option>
                </select>
              </div>

              {input.customCodec.scalingModel === 'interframe' && (
                <div>
                  <label
                    htmlFor="custom-efficiency"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Efficiency Factor (H.264 = 1.00)
                  </label>
                  <input
                    id="custom-efficiency"
                    type="number"
                    min="0.1"
                    max="10"
                    step="0.05"
                    value={input.customCodec.efficiencyFactor}
                    onChange={(e) =>
                      onCustomCodecChange({
                        efficiencyFactor: Math.max(0.05, Number(e.target.value) || 0.05),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              {input.customCodec.scalingModel === 'mezzanine' && (
                <div>
                  <label
                    htmlFor="custom-ref-mbps"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Ref. Mbps @ 1080p 29.97fps
                  </label>
                  <input
                    id="custom-ref-mbps"
                    type="number"
                    min="1"
                    max="5000"
                    step="1"
                    value={input.customCodec.referenceMbps1080p30}
                    onChange={(e) =>
                      onCustomCodecChange({
                        referenceMbps1080p30: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 2. Resolution */}
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Resolution
          </h2>
          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <span>{formatAspectRatio(input.width, input.height)}</span>
            <span aria-hidden="true">/</span>
            <span>{megapixels} MP</span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Quick resolution presets">
          {QUICK_RESOLUTIONS.map((presetId) => {
            const preset = RESOLUTION_PRESETS.find((r) => r.id === presetId)!;
            const active = input.width === preset.width && input.height === preset.height;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange({ width: preset.width, height: preset.height })}
                aria-pressed={active}
                className={`px-2.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                }`}
              >
                {preset.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr_auto] items-end gap-2.5">
          <div>
            <label
              htmlFor="resolution-width"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Width (px)
            </label>
            <input
              id="resolution-width"
              type="number"
              min="16"
              max="32768"
              step="2"
              value={input.width || ''}
              onChange={(e) => handleWidthChange(e.target.value)}
              className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <button
            type="button"
            onClick={onSwapDimensions}
            aria-label="Swap width and height"
            title="Swap width and height"
            className="h-10 px-2.5 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
          </button>

          <div>
            <label
              htmlFor="resolution-height"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Height (px)
            </label>
            <input
              id="resolution-height"
              type="number"
              min="16"
              max="32768"
              step="2"
              value={input.height || ''}
              onChange={(e) => handleHeightChange(e.target.value)}
              className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <button
            type="button"
            onClick={onToggleAspectLock}
            aria-label={aspectLocked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
            aria-pressed={aspectLocked}
            title={aspectLocked ? 'Aspect ratio locked' : 'Aspect ratio unlocked'}
            className={`h-10 px-2.5 flex items-center justify-center rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              aspectLocked
                ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {aspectLocked ? (
              <Lock className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Unlock className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div>
          <label
            htmlFor="resolution-preset-select"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
          >
            All Resolution Presets (Cinema, Ultrawide, Vertical)
          </label>
          <select
            id="resolution-preset-select"
            value={
              RESOLUTION_PRESETS.find((r) => r.width === input.width && r.height === input.height)
                ?.id ?? 'custom'
            }
            onChange={(e) => {
              const found = RESOLUTION_PRESETS.find((r) => r.id === e.target.value);
              if (found) onChange({ width: found.width, height: found.height });
            }}
            className="w-full h-9 px-3 text-xs bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="custom">
              Custom ({input.width} x {input.height})
            </option>
            {RESOLUTION_PRESETS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 3. Framerate */}
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Framerate
          </h2>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {input.fps > 0 ? `${(1000 / input.fps).toFixed(2)} ms / frame` : '-'}
          </span>
        </div>

        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Framerate presets">
          {FRAMERATE_PRESETS.map((preset) => {
            const active = Math.abs(input.fps - preset.value) < 0.005;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => onChange({ fps: preset.value })}
                aria-pressed={active}
                className={`px-2 py-2 text-xs font-mono tabular-nums font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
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

        <div>
          <label
            htmlFor="framerate-input"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
          >
            Custom Framerate (fps, supports fractional NTSC & HFR)
          </label>
          <div className="relative">
            <input
              id="framerate-input"
              type="number"
              min="0.1"
              max="10000"
              step="any"
              value={input.fps || ''}
              onChange={(e) => onChange({ fps: e.target.value === '' ? 0 : Number(e.target.value) })}
              className="w-full h-10 pl-3 pr-12 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400 pointer-events-none">
              fps
            </span>
          </div>
        </div>
      </div>

      {/* 4. Scene Complexity OR Target File Size */}
      {input.mode === 'estimate' ? (
        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Motion & Scene Complexity
            </h2>
            <span className="text-xs font-mono tabular-nums text-blue-600 dark:text-blue-400 font-medium">
              Factor {input.motionFactor.toFixed(2)}x
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Motion complexity presets">
            {MOTION_PRESETS.map((preset) => {
              const active = Math.abs(input.motionFactor - preset.factor) < 0.05;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onChange({ motionFactor: preset.factor })}
                  aria-pressed={active}
                  className={`px-2 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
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

          <div>
            <label htmlFor="motion-slider" className="sr-only">
              Motion complexity factor
            </label>
            <input
              id="motion-slider"
              type="range"
              min="0.5"
              max="6"
              step="0.1"
              value={input.motionFactor}
              onChange={(e) => onChange({ motionFactor: Number(e.target.value) })}
              className="w-full precision-slider"
            />
            <div className="flex justify-between text-[11px] font-mono text-slate-400 mt-1">
              <span>0.5x Static</span>
              <span>2.0x Standard</span>
              <span>4.0x Action</span>
              <span>6.0x Grain/Chaos</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Target File Size Budget
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Reverse bitrate solver
            </span>
          </div>

          <div className="grid grid-cols-[1fr_auto] gap-2">
            <div>
              <label htmlFor="target-file-size" className="sr-only">
                Target file size
              </label>
              <input
                id="target-file-size"
                type="number"
                min="0.1"
                step="any"
                value={displayedTargetSize || ''}
                onChange={(e) => handleTargetSizeInput(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-900">
              {(['MB', 'GB'] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  onClick={() => onTargetSizeUnitChange(unit)}
                  aria-pressed={targetSizeUnit === unit}
                  className={`px-3 h-9 text-xs font-mono font-medium rounded-md transition-colors cursor-pointer ${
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

          <div className="flex flex-wrap gap-1.5">
            {[
              { label: '25 MB (Email/Chat)', mb: 25 },
              { label: '100 MB (Web)', mb: 100 },
              { label: '500 MB', mb: 500 },
              { label: '4.3 GB (DVD)', mb: 4.3 * 1024 },
              { label: '25 GB (Blu-ray)', mb: 25 * 1024 },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onChange({ targetFileSizeMB: item.mb })}
                className="px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 5. Color Pipeline, Audio & Duration */}
      <div className="p-5 sm:p-6 space-y-5">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Color Pipeline, Audio & Duration
        </h2>

        {/* Bit Depth + Chroma + HDR */}
        <div className="space-y-3.5">
          <div>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Bit Depth
            </span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Bit depth">
              {BIT_DEPTHS.map((depth) => {
                const active = input.bitDepth === depth;
                return (
                  <button
                    key={depth}
                    type="button"
                    onClick={() => onChange({ bitDepth: depth })}
                    aria-pressed={active}
                    className={`py-2 px-2 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {depth}-bit
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Chroma Subsampling
            </span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Chroma subsampling">
              {CHROMA_OPTIONS.map((chroma) => {
                const active = input.chroma === chroma;
                return (
                  <button
                    key={chroma}
                    type="button"
                    onClick={() => onChange({ chroma })}
                    aria-pressed={active}
                    className={`py-2 px-2 text-xs font-mono tabular-nums rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {chroma}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
          <div>
            <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
              HDR Signaling Headroom (PQ / HLG)
            </span>
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Adds ~18% luma headroom on inter-frame delivery codecs
            </span>
          </div>
          <input
            type="checkbox"
            checked={input.hdr}
            onChange={(e) => onChange({ hdr: e.target.checked })}
            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
          />
        </label>

        {/* Audio & Container */}
        <div className="grid grid-cols-1 gap-3">
          <div>
            <label
              htmlFor="audio-preset"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Audio Track Bitrate
            </label>
            <select
              id="audio-preset"
              value={matchingAudioPreset ? matchingAudioPreset.id : 'custom'}
              onChange={(e) => {
                const found = AUDIO_PRESETS.find((a) => a.id === e.target.value);
                if (found) onChange({ audioBitrateKbps: found.bitrateKbps });
              }}
              className="w-full h-9 px-3 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {AUDIO_PRESETS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
              {!matchingAudioPreset && (
                <option value="custom">Custom ({input.audioBitrateKbps} kbps)</option>
              )}
            </select>
          </div>

          <div>
            <label
              htmlFor="container-select"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Container Overhead
            </label>
            <select
              id="container-select"
              value={input.containerId}
              onChange={(e) => onChange({ containerId: e.target.value })}
              className="w-full h-9 px-3 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {CONTAINER_PRESETS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Duration */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Clip Duration
            </span>
            <div className="flex items-center gap-1">
              {QUICK_DURATIONS.map((d) => {
                const active = input.durationSeconds === d.seconds;
                return (
                  <button
                    key={d.label}
                    type="button"
                    onClick={() => onChange({ durationSeconds: d.seconds })}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="duration-hours" className="block text-[11px] text-slate-500 mb-0.5">
                Hours
              </label>
              <input
                id="duration-hours"
                type="number"
                min="0"
                max="999"
                value={hours}
                onChange={(e) => updateDuration(Number(e.target.value), minutes, seconds)}
                className="w-full h-9 px-2.5 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label htmlFor="duration-minutes" className="block text-[11px] text-slate-500 mb-0.5">
                Minutes
              </label>
              <input
                id="duration-minutes"
                type="number"
                min="0"
                max="59"
                value={minutes}
                onChange={(e) => updateDuration(hours, Number(e.target.value), seconds)}
                className="w-full h-9 px-2.5 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label htmlFor="duration-seconds" className="block text-[11px] text-slate-500 mb-0.5">
                Seconds
              </label>
              <input
                id="duration-seconds"
                type="number"
                min="0"
                max="59"
                value={seconds}
                onChange={(e) => updateDuration(hours, minutes, Number(e.target.value))}
                className="w-full h-9 px-2.5 text-sm font-mono tabular-nums bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
