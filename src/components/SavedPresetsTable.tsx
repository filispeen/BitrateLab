import { BookmarkPlus, Download, Trash2 } from 'lucide-react';
import {
  BitrateInput,
  formatBitrate,
  formatDuration,
  formatStorageSize,
} from '../utils/bitrate';

export interface SavedPreset {
  id: string;
  label: string;
  codecName: string;
  input: BitrateInput;
  videoBitrateMbps: number;
  totalBitrateMbps: number;
  bpp: number;
  fileSizeMB: number;
}

interface SavedPresetsTableProps {
  presets: SavedPreset[];
  onLoadPreset: (preset: SavedPreset) => void;
  onDeletePreset: (id: string) => void;
  onClearAll: () => void;
  onSaveCurrent: () => void;
  canSave: boolean;
}

export function SavedPresetsTable({
  presets,
  onLoadPreset,
  onDeletePreset,
  onClearAll,
  onSaveCurrent,
  canSave,
}: SavedPresetsTableProps) {
  const totalStorageMB = presets.reduce((sum, p) => sum + p.fileSizeMB, 0);
  const totalDurationSec = presets.reduce((sum, p) => sum + p.input.durationSeconds, 0);
  const aggregateSize = formatStorageSize(totalStorageMB);

  const handleExportCsv = () => {
    if (presets.length === 0) return;
    const headers = [
      'Label',
      'Codec',
      'Width',
      'Height',
      'FPS',
      'BitDepth',
      'Chroma',
      'DurationSec',
      'VideoBitrateMbps',
      'TotalBitrateMbps',
      'BPP',
      'FileSizeMB',
    ];
    const lines = [
      headers.join(','),
      ...presets.map((p) =>
        [
          `"${p.label.replace(/"/g, '""')}"`,
          `"${p.codecName.replace(/"/g, '""')}"`,
          p.input.width,
          p.input.height,
          p.input.fps,
          p.input.bitDepth,
          p.input.chroma,
          p.input.durationSeconds,
          p.videoBitrateMbps.toFixed(3),
          p.totalBitrateMbps.toFixed(3),
          p.bpp.toFixed(5),
          p.fileSizeMB.toFixed(2),
        ].join(',')
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'bitratelab-presets.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section
      id="saved-presets"
      aria-labelledby="saved-presets-heading"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
    >
      <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2
            id="saved-presets-heading"
            className="text-base font-semibold text-slate-900 dark:text-slate-100"
          >
            Saved Encoding Presets & Project Storage
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {presets.length > 0 ? (
              <>
                {presets.length} {presets.length === 1 ? 'clip' : 'clips'} · Total runtime{' '}
                <span className="font-mono tabular-nums">{formatDuration(totalDurationSec)}</span> ·
                Aggregate storage{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                  {aggregateSize.value} {aggregateSize.unit}
                </span>
              </>
            ) : (
              'Pin configurations to compare bitrates across clips or budget multi-camera project storage.'
            )}
          </p>
        </div>

        {presets.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={onClearAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              Clear All
            </button>
          </div>
        )}
      </div>

      {presets.length === 0 ? (
        <div className="p-8 sm:p-10 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No saved encoding presets yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Save your current codec, resolution, and framerate setup to compare variants side by side or export a CSV encoding sheet.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={onSaveCurrent}
              disabled={!canSave}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
              Save Current Configuration
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5">Configuration</th>
                <th className="py-3 px-4">Signal</th>
                <th className="py-3 px-4 text-right">Video Bitrate</th>
                <th className="py-3 px-4 text-right">BPP</th>
                <th className="py-3 px-4 text-right">Duration</th>
                <th className="py-3 px-4 text-right">File Size</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800 text-sm">
              {presets.map((preset) => {
                const br = formatBitrate(preset.videoBitrateMbps);
                const size = formatStorageSize(preset.fileSizeMB);
                return (
                  <tr
                    key={preset.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors"
                  >
                    <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {preset.codecName}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {preset.input.width}x{preset.input.height} · {preset.input.fps} fps ·{' '}
                      {preset.input.bitDepth}-bit {preset.input.chroma}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {br.value}
                      </span>{' '}
                      <span className="text-xs text-slate-500">{br.unit}</span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {preset.bpp.toFixed(4)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatDuration(preset.input.durationSeconds)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {size.value} {size.unit}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onLoadPreset(preset)}
                          aria-label={`Load ${preset.label}`}
                          className="px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePreset(preset.id)}
                          aria-label={`Delete ${preset.label}`}
                          className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-md transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
