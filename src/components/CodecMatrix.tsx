import { useMemo, useState } from 'react';
import { ArrowUpDown, Search } from 'lucide-react';
import { CodecCategory } from '../utils/codecs';
import { CodecComparisonRow, formatBitrate, formatStorageSize } from '../utils/bitrate';

interface CodecMatrixProps {
  rows: CodecComparisonRow[];
  activeCodecId: string;
  resolutionLabel: string;
  fps: number;
  onSelectCodec: (codecId: string) => void;
}

type CategoryFilter = 'all' | 'delivery' | 'mezzanine' | 'lossless';
type SortField = 'videoBitrateMbps' | 'bpp' | 'gbPerHour' | 'name';

const CATEGORY_LABELS: Record<CodecCategory, string> = {
  delivery: 'Delivery',
  mezzanine: 'Mezzanine',
  lossless: 'Lossless',
  uncompressed: 'Raw',
  custom: 'Custom',
};

export function CodecMatrix({
  rows,
  activeCodecId,
  resolutionLabel,
  fps,
  onSelectCodec,
}: CodecMatrixProps) {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('delivery');
  const [query, setQuery] = useState('');
  const [sortField, setSortField] = useState<SortField>('videoBitrateMbps');
  const [sortAsc, setSortAsc] = useState(true);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((row) => {
        if (categoryFilter === 'delivery' && row.category !== 'delivery' && row.category !== 'custom') {
          return false;
        }
        if (categoryFilter === 'mezzanine' && row.category !== 'mezzanine' && row.category !== 'custom') {
          return false;
        }
        if (
          categoryFilter === 'lossless' &&
          row.category !== 'lossless' &&
          row.category !== 'uncompressed'
        ) {
          return false;
        }
        if (q && !row.name.toLowerCase().includes(q) && !row.shortName.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dir = sortAsc ? 1 : -1;
        if (sortField === 'name') {
          return a.name.localeCompare(b.name) * dir;
        }
        return (a[sortField] - b[sortField]) * dir;
      });
  }, [rows, categoryFilter, query, sortField, sortAsc]);

  const maxVisibleMbps = useMemo(() => {
    return filtered.reduce((max, row) => Math.max(max, row.videoBitrateMbps), 0.1);
  }, [filtered]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  return (
    <section
      id="codec-matrix"
      aria-labelledby="codec-matrix-heading"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
    >
      <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2
            id="codec-matrix-heading"
            className="text-base font-semibold text-slate-900 dark:text-slate-100"
          >
            Codec Comparison Matrix
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Side-by-side bitrates at{' '}
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {resolutionLabel} · {fps} fps
            </span>
            . Select any codec to load it into the calculator.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Interactive segmented filter */}
          <div
            role="group"
            aria-label="Filter codecs by category"
            className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200/80 dark:border-slate-800"
          >
            {(
              [
                { id: 'delivery', label: 'Delivery' },
                { id: 'mezzanine', label: 'Mezzanine' },
                { id: 'lossless', label: 'Lossless / Raw' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((tab) => {
              const active = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  aria-pressed={active}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="codec-matrix-search" className="sr-only">
              Search codecs
            </label>
            <input
              id="codec-matrix-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter codecs..."
              className="h-9 pl-8 pr-3 w-44 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-3 px-5">
                <button
                  type="button"
                  onClick={() => toggleSort('name')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                >
                  Codec
                  <ArrowUpDown className="w-3 h-3" aria-hidden="true" />
                </button>
              </th>
              <th className="py-3 px-4 hidden sm:table-cell">Category</th>
              <th className="py-3 px-4 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('videoBitrateMbps')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                >
                  Video Bitrate
                  <ArrowUpDown className="w-3 h-3" aria-hidden="true" />
                </button>
              </th>
              <th className="py-3 px-4 w-44 hidden md:table-cell">Relative Scale</th>
              <th className="py-3 px-4 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('bpp')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                >
                  BPP
                  <ArrowUpDown className="w-3 h-3" aria-hidden="true" />
                </button>
              </th>
              <th className="py-3 px-4 text-right hidden lg:table-cell">Compression</th>
              <th className="py-3 px-4 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('gbPerHour')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                >
                  Storage / hr
                  <ArrowUpDown className="w-3 h-3" aria-hidden="true" />
                </button>
              </th>
              <th className="py-3 px-5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800 text-sm">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No codecs match your current filter. Try switching to &ldquo;All&rdquo; or clearing the search box.
                </td>
              </tr>
            ) : (
              filtered.map((row) => {
                const isActive = row.codecId === activeCodecId;
                const br = formatBitrate(row.videoBitrateMbps);
                const hrSize = formatStorageSize(row.gbPerHour * 1024);
                const barWidth = Math.max(3, Math.min(100, (row.videoBitrateMbps / maxVisibleMbps) * 100));

                return (
                  <tr
                    key={row.codecId}
                    className={`transition-colors ${
                      isActive
                        ? 'bg-blue-50/70 dark:bg-blue-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      <span>{row.name}</span>
                      {isActive && (
                        <span className="ml-2 text-xs font-medium text-blue-600 dark:text-blue-400">
                          (Active)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400 hidden sm:table-cell whitespace-nowrap">
                      {CATEGORY_LABELS[row.category]}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {br.value}
                      </span>{' '}
                      <span className="text-xs text-slate-500">{br.unit}</span>
                    </td>
                    <td className="py-3 px-4 hidden md:table-cell">
                      <div className="h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            isActive ? 'bg-blue-600 dark:bg-blue-500' : 'bg-slate-400 dark:bg-slate-500'
                          }`}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {row.bpp.toFixed(4)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400 hidden lg:table-cell whitespace-nowrap">
                      {row.compressionRatio >= 100
                        ? `${Math.round(row.compressionRatio)}:1`
                        : `${row.compressionRatio.toFixed(1)}:1`}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {hrSize.value} {hrSize.unit}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectCodec(row.codecId)}
                        disabled={isActive}
                        aria-label={`Select ${row.name}`}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          isActive
                            ? 'text-blue-600 dark:text-blue-400 cursor-default'
                            : 'text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer'
                        }`}
                      >
                        {isActive ? 'Selected' : 'Use'}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
