import { useEffect, useMemo, useState } from 'react';
import { Moon, RotateCcw, Sun } from 'lucide-react';
import { getCodecById } from './utils/codecs';
import {
  BitrateInput,
  CalculatorMode,
  CustomCodecConfig,
  buildCodecComparisonMatrix,
  buildFramerateScalingCurve,
  calculateBitrate,
} from './utils/bitrate';
import { TopBar } from './components/TopBar';
import { ParameterControls } from './components/ParameterControls';
import { BitrateReadout } from './components/BitrateReadout';
import { CodecMatrix } from './components/CodecMatrix';
import { ScalingCurveChart } from './components/ScalingCurveChart';
import { SavedPreset, SavedPresetsTable } from './components/SavedPresetsTable';
import { CompressPanel } from './components/CompressPanel';

const STORAGE_KEY = 'bitratelab_saved_presets_v1';
const THEME_KEY = 'bitratelab_theme_v1';

const DEFAULT_INPUT: BitrateInput = {
  mode: 'estimate',
  codecId: 'h264',
  customCodec: {
    name: 'EVC Main',
    ffmpegEncoder: 'libxeve',
    scalingModel: 'interframe',
    efficiencyFactor: 0.55,
    referenceMbps1080p30: 150,
  },
  width: 1920,
  height: 1080,
  fps: 60,
  motionFactor: 2.0,
  bitDepth: 8,
  chroma: '4:2:0',
  hdr: false,
  audioBitrateKbps: 192,
  containerId: 'mp4',
  durationSeconds: 3600,
  targetFileSizeMB: 500,
};

function loadInitialPresets(): SavedPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [input, setInput] = useState<BitrateInput>(DEFAULT_INPUT);
  const [aspectLocked, setAspectLocked] = useState(false);
  const [targetSizeUnit, setTargetSizeUnit] = useState<'MB' | 'GB'>('MB');
  const [presets, setPresets] = useState<SavedPreset[]>(loadInitialPresets);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
    } catch {
      // Ignore storage errors
    }
  }, [presets]);

  const result = useMemo(() => calculateBitrate(input), [input]);

  const comparisonRows = useMemo(
    () => (result.valid ? buildCodecComparisonMatrix(input, result) : []),
    [input, result]
  );

  const scalingPoints = useMemo(
    () => (result.valid ? buildFramerateScalingCurve(input) : []),
    [input, result.valid]
  );

  const handlePatch = (patch: Partial<BitrateInput>) => {
    setInput((prev) => ({ ...prev, ...patch }));
  };

  const handleCustomCodecPatch = (patch: Partial<CustomCodecConfig>) => {
    setInput((prev) => ({
      ...prev,
      customCodec: { ...prev.customCodec, ...patch },
    }));
  };

  const handleSelectCodec = (codecId: string) => {
    const spec = getCodecById(codecId);
    if (spec) {
      setInput((prev) => ({
        ...prev,
        codecId,
        bitDepth: spec.defaultBitDepth,
        chroma: spec.defaultChroma,
        containerId: spec.defaultContainer,
      }));
    } else {
      setInput((prev) => ({ ...prev, codecId }));
    }
  };

  const handleSwapDimensions = () => {
    setInput((prev) => ({ ...prev, width: prev.height, height: prev.width }));
  };

  const handleModeChange = (mode: CalculatorMode) => {
    setInput((prev) => ({ ...prev, mode }));
  };

  const handleReset = () => {
    setInput(DEFAULT_INPUT);
    setAspectLocked(false);
    setTargetSizeUnit('MB');
  };

  const handleSavePreset = () => {
    if (!result.valid) return;
    const label = `${result.codecShortName} ${input.width}x${input.height} @ ${input.fps}fps`;
    const next: SavedPreset = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      codecName: result.codecName,
      input: {
        ...input,
        customCodec: { ...input.customCodec },
      },
      videoBitrateMbps: result.videoBitrateMbps,
      totalBitrateMbps: result.totalBitrateMbps,
      bpp: result.bpp,
      fileSizeMB: result.fileSizeMB,
    };
    setPresets((prev) => [next, ...prev]);
  };

  const handleLoadPreset = (preset: SavedPreset) => {
    setInput({
      ...preset.input,
      customCodec: { ...preset.input.customCodec },
    });
    const el = document.getElementById('calculator');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const handleDeletePreset = (id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
  };

  const handleDetectedDuration = (durationSeconds: number) => {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return;
    setInput((prev) => ({
      ...prev,
      mode: 'target_size',
      durationSeconds: Math.max(1, Math.round(durationSeconds)),
    }));
  };

  const handleFocusControl = (elementId: string) => {
    if (elementId === 'target-file-size') {
      setInput((prev) => ({ ...prev, mode: 'target_size' }));
    }
    window.setTimeout(() => {
      const el = document.getElementById(elementId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    }, 30);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <TopBar
        onSavePreset={handleSavePreset}
        canSave={result.valid}
        savedCount={presets.length}
      />

      <main id="calculator" className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Page Heading + Workspace Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-1 max-w-2xl">
            <h1
              className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50"
              style={{ textWrap: 'balance' }}
            >
              Video Bitrate & Storage Calculator
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Compute encoding bitrates, bits per pixel, uncompressed data rates, and file sizes for any video codec, custom resolution, and framerate.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* Calculation mode segmented control */}
            <div
              role="group"
              aria-label="Calculation mode"
              className="inline-flex items-center p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800"
            >
              <button
                type="button"
                onClick={() => handleModeChange('estimate')}
                aria-pressed={input.mode === 'estimate'}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  input.mode === 'estimate'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Estimate Bitrate
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('target_size')}
                aria-pressed={input.mode === 'target_size'}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  input.mode === 'target_size'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Target File Size
              </button>
            </div>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {darkMode ? (
                <>
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  Light
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  Dark
                </>
              )}
            </button>
          </div>
        </div>

        {/* Asymmetric Split Console: Left Controls + Right Primary Output & Scaling Curve */}
        <div className="grid grid-cols-1 lg:grid-cols-[420px_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)] gap-6 items-start">
          <ParameterControls
            input={input}
            aspectLocked={aspectLocked}
            targetSizeUnit={targetSizeUnit}
            onChange={handlePatch}
            onCustomCodecChange={handleCustomCodecPatch}
            onSelectCodec={handleSelectCodec}
            onToggleAspectLock={() => setAspectLocked((prev) => !prev)}
            onSwapDimensions={handleSwapDimensions}
            onTargetSizeUnitChange={setTargetSizeUnit}
          />

          <div className="space-y-6 min-w-0">
            <BitrateReadout input={input} result={result} />

            {result.valid && (
              <ScalingCurveChart
                points={scalingPoints}
                activeCodecId={input.codecId}
                activeCodecName={result.codecShortName}
                activeFps={input.fps}
                width={input.width}
                height={input.height}
                onSelectFps={(fps) => handlePatch({ fps })}
              />
            )}
          </div>
        </div>

        {/* Client-side Local Video Compressor synced with BitrateLab state */}
        <CompressPanel
          input={input}
          targetSizeUnit={targetSizeUnit}
          onDetectedDuration={handleDetectedDuration}
          onSelectCodec={handleSelectCodec}
          onFocusControl={handleFocusControl}
          onTargetFileSizeChange={(targetFileSizeMB) =>
            setInput((prev) => ({ ...prev, mode: 'target_size', targetFileSizeMB }))
          }
          onTargetSizeUnitChange={setTargetSizeUnit}
        />

        {/* Full-Width Codec Comparison Matrix */}
        {result.valid && (
          <CodecMatrix
            rows={comparisonRows}
            activeCodecId={input.codecId}
            resolutionLabel={`${input.width} x ${input.height}`}
            fps={input.fps}
            onSelectCodec={handleSelectCodec}
          />
        )}

        {/* Saved Presets & Project Storage Budget */}
        <SavedPresetsTable
          presets={presets}
          onLoadPreset={handleLoadPreset}
          onDeletePreset={handleDeletePreset}
          onClearAll={() => setPresets([])}
          onSaveCurrent={handleSavePreset}
          canSave={result.valid}
        />
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 mt-12 py-6">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <p>BitrateLab · Video engineering bitrate and storage estimator</p>
          <p>Bitrates use decimal Mbps (10^6 bps); file sizes use binary MiB/GiB (1024^2 / 1024^3 bytes).</p>
        </div>
      </footer>
    </div>
  );
}
