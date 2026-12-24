# BitrateLab

[![Deploy to GitHub Pages](https://github.com/filispeen/BitrateLab/actions/workflows/deploy.yml/badge.svg)](https://github.com/filispeen/BitrateLab/actions/workflows/deploy.yml)

**BitrateLab** is a static web-based video bitrate, bits-per-pixel (BPP), storage, and FFmpeg command calculator supporting any video codec (`vcodec`), arbitrary resolution, and arbitrary framerate. It runs entirely client-side with zero backend dependencies or API keys.

**Live site:** [https://filispeen.github.io/BitrateLab/](https://filispeen.github.io/BitrateLab/)

## Features

- **18 Built-in Video Codecs + Custom Codec Profiles**
  - **Delivery / Streaming (Inter-frame):** H.264 (AVC), H.265 (HEVC), AV1, VP9, H.266 (VVC), VP8, MPEG-4 Part 2, MPEG-2
  - **Mezzanine / Intermediate (Intra-frame):** Apple ProRes (422 Proxy, 422 LT, 422, 422 HQ, 4444), Avid DNxHR (SQ, HQX), Motion JPEG (MJPEG)
  - **Lossless & Raw:** FFV1 (Lossless), Uncompressed Raw Video
  - **Custom Codec:** Define any codec name, FFmpeg `-c:v` encoder flag, scaling model (inter-frame relative to H.264, intra-frame mezzanine Mbps @ 1080p30, or exact raw pixel math), and efficiency factor
- **Arbitrary Resolution & Framerate**
  - Quick presets (360p through 8K UHD, 4K DCI, 6K Cinema, 9:16 vertical, 21:9 ultrawide) plus free numeric Width/Height inputs (16 px to 32,768 px), aspect-ratio lock, orientation swap, and reduced aspect ratio readout
  - Standard broadcast/cinema/HFR framerates (23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, 240 fps) plus arbitrary integer or fractional framerates up to 10,000 fps
- **Dual Calculation Modes**
  - **Estimate Bitrate:** Computes recommended video bitrate, practical VBR min/max range, total muxed stream rate, BPP, raw uncompressed rate, compression ratio, file size, and upload/transfer times across 10 Mbps to 10 Gbps links
  - **Target File Size:** Solves for the exact maximum video bitrate needed to fit a file size budget (MB or GB) after accounting for audio bitrate and container overhead, with visual quality tier assessment
- **Color Pipeline, Audio & Muxing**
  - Bit depth (`8-bit`, `10-bit`, `12-bit`, `16-bit`), chroma subsampling (`4:2:0`, `4:2:2`, `4:4:4`, `4:4:4:4`), optional HDR (PQ/HLG) headroom, audio bitrate presets (None, Opus, AAC, AC-3 5.1, PCM 16/24-bit), and container overhead (MP4, MKV, WebM, MOV, MPEG-TS, Raw)
- **Visual Analysis & Workflow Tools**
  - **Framerate Scaling Curve:** Interactive SVG chart comparing the active codec against an H.264 baseline from 15 fps to 240 fps; click any node to apply that framerate
  - **Codec Comparison Matrix:** Filterable, searchable, sortable side-by-side table of all codecs at your exact signal parameters
  - **FFmpeg Command Generator:** Live, copyable reference `ffmpeg` command matching all selected parameters
  - **Saved Presets & CSV Export:** Pin configurations in browser `localStorage`, calculate aggregate multi-clip project storage, and export to CSV
  - **Light & Dark Studio Modes:** High-contrast light and dark themes tailored for grading and encoding workspaces
  - **Local Video Compressor (Target Size):** Compress video files 100% locally in the browser using single-threaded FFmpeg.wasm (`@ffmpeg/ffmpeg` + `@ffmpeg/util`) with zero uploads and no COOP/COEP headers required

## Local Video Compression (Browser-Side)

BitrateLab includes a zero-upload client-side video compressor synced directly with the calculator's `Target File Size`, codec, audio bitrate, and duration controls:

- **Privacy & Lazy Loading:** Video bytes never leave the browser. The FFmpeg.wasm engine (~30 MB) is not downloaded on page load; it loads lazily via `toBlobURL` only when encoding starts (or when probing an unsupported container like `.mkv`).
- **Iframe & GitHub Pages Compatible:** Runs in single-threaded Web Worker mode without `SharedArrayBuffer` or `crossOriginIsolated` headers.
- **2-Pass ABR Precision:** Defaults to 2-pass average bitrate encoding with conservative container overhead reservation (2.5% to 3%) to hit the target size reliably, plus a 1-pass VBV option for faster runs and one-click tighter retry if a file overshoots.
- **Browser Codec Mapping:**
  - `H.264` (including `h264_nvenc`/`qsv`/`amf`/`videotoolbox`/`vaapi`) → `libx264` (`.mp4`, `aac`, `-movflags +faststart`)
  - `H.265 / HEVC` (including hardware variants) → `libx265` (`.mp4`, `aac`, `-tag:v hvc1`)
  - `VP9` → `libvpx-vp9` (`.webm`, `libopus`)
  - `AV1` → `libaom-av1` or `libsvtav1` depending on active WASM build support
  - `VP8` → `libvpx` (`.webm`, `libopus`); mezzanine/lossless/uncompressed profiles map to `libx264` (`.mp4`) with an explicit UI notice
  - Before encoding begins, BitrateLab verifies encoder availability inside the active WASM build and suggests available alternatives if missing.
- **Memory Limits:** In-memory processing (MEMFS) displays a warning above **300 MiB** and blocks files larger than **1 GiB** to prevent browser tab crashes. All temporary virtual filesystem artifacts and `ObjectURL` handles are deterministically cleaned up on completion, error, cancel, or page unload.

## Calculation Models

- **Bitrate units:** Decimal megabits per second (`1 Mbps = 1,000,000 bps`).
- **Storage units:** Binary mebibytes/gibibytes (`1 MB = 1,048,576 bytes`, `1 GB = 1,024 MB`).
- **Uncompressed video:** Exact pixel math: `Width * Height * FPS * ChromaSamplesPerPixel * BitDepth / 1,000,000` (where `4:2:0 = 1.5`, `4:2:2 = 2.0`, `4:4:4 = 3.0`, `4:4:4:4 = 4.0`).
- **Mezzanine (Intra-frame):** Scales the codec's 1080p @ 29.97 fps reference bitrate linearly with pixel count and framerate.
- **Delivery (Inter-frame):** Uses a calibrated sub-linear spatial (`pixels^0.86`) and temporal (`fps^0.72`) redundancy model anchored to an H.264 1080p 30 fps baseline, scaled by scene motion complexity, color pipeline factors, and codec relative efficiency.

## Getting Started

### Prerequisites

- Node.js 20+ (Node.js 22 recommended)
- npm

### Local Development

```bash
git clone https://github.com/filispeen/BitrateLab.git
cd BitrateLab
npm install
npm run dev
```

The development server runs at `http://localhost:3000`. No `.env` file or environment variables are required.

### Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the Vite development server on port 3000 |
| `npm run build` | Build the static production bundle into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run lint` | Run TypeScript type checking (`tsc --noEmit`) |
| `npx tsx --test src/utils/bitrate.test.ts src/utils/compression-plan.test.ts src/utils/transcoder.test.ts` | Run the pure-logic unit test suite |

## Project Structure

```text
.
├── .github/workflows/deploy.yml   # GitHub Pages CI/CD workflow
├── public/.nojekyll               # Disables Jekyll processing on GitHub Pages
├── src/
│   ├── components/
│   │   ├── BitrateReadout.tsx     # Primary bitrate, storage, transfer, and FFmpeg output
│   │   ├── CodecMatrix.tsx        # Filterable and sortable codec comparison table
│   │   ├── CompressPanel.tsx      # Client-side target-size video compressor (FFmpeg.wasm)
│   │   ├── ParameterControls.tsx  # Codec, resolution, fps, motion, color, audio, duration inputs
│   │   ├── SavedPresetsTable.tsx  # Saved presets, aggregate storage, and CSV export
│   │   ├── ScalingCurveChart.tsx  # Interactive SVG framerate scaling curve
│   │   └── TopBar.tsx             # Navigation header
│   ├── utils/
│   │   ├── bitrate.ts             # Core bitrate, BPP, target-size solver, and FFmpeg logic
│   │   ├── bitrate.test.ts        # Unit tests (node:test)
│   │   ├── codecs.ts              # Codec catalog and resolution/fps/audio/container presets
│   │   ├── compression-plan.ts    # Pure target-size compression plan & codec mapping
│   │   ├── compression-plan.test.ts # Compression plan unit tests (node:test)
│   │   ├── transcoder.ts          # Lazy FFmpeg.wasm adapter, prober, and CompressionController
│   │   └── transcoder.test.ts     # Transcoder controller unit tests (node:test)
│   ├── App.tsx                    # Main workspace state and layout
│   ├── index.css                  # Tailwind CSS v4 styles and dark mode configuration
│   └── main.tsx                   # React entrypoint
├── index.html
├── package.json
└── vite.config.ts
```

## Deployment (GitHub Pages)

This repository includes `.github/workflows/deploy.yml` configured for automated static deployment:

1. Push the repository to GitHub (`main` or `master` branch).
2. In your repository settings, open **Settings -> Pages**.
3. Under **Build and deployment -> Source**, select **GitHub Actions**.
4. Each push runs unit tests, builds the Vite bundle with relative asset paths (`base: './'`), and publishes `dist/` to GitHub Pages.

## Tech Stack

- [React 19](https://react.dev/) & [TypeScript](https://www.typescriptlang.org/)
- [Vite](https://vite.dev/)
- [Tailwind CSS v4](https://tailwindcss.com/)
- [Lucide React](https://lucide.dev/)

## License

Apache-2.0