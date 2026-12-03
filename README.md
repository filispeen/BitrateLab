# Bitrate Calculator

A zero-dependency, client-side video bitrate calculator with live file size estimation and hardware-aware `ffmpeg` command generation.

## Features

* 19 video codecs: H.264, H.265/HEVC, H.266/VVC, VP8, VP9, AV1, MPEG-2, MPEG-4, Theora, ProRes (422 LT, 422, 422 HQ, 4444, RAW), Avid DNxHD/DNxHR, REDCODE RAW, BRAW, and CinemaDNG
* Resolutions from 240p to 8K and frame rates from 24 to 240 fps, plus custom dimensions and custom FPS inputs
* Six quality presets with use-case tooltips paired with a continuous 1 to 100% slider
* Two-column layout that keeps encoding inputs on the left and live output metrics (recommended bitrate, VBR min/max, pixels per second, size rates, and total estimated size) pinned on the right
* Duration and audio calculator supporting hours/minutes/seconds or quick presets (15s to 2h), audio tracks from 0 to 320 kbps AAC, and VBR size bounds
* WebGL GPU detection (`CPU`, `NVIDIA NVENC`, `AMD AMF`, `Intel QSV`) and OS detection (`Linux`, `macOS`, `Windows` for `NUL` vs `/dev/null` in 2-pass commands), with manual overrides and AV1 hardware generation warnings
* Keyboard-accessible copy buttons for `-b:v`, `-minrate`, `-maxrate`, size metrics, and the full one-line `ffmpeg` command with live-region feedback
* Dark and light themes with `localStorage` persistence

## Project structure

```text
Bitrate-Calc/
├── index.html   # Semantic HTML5 landmarks and accessible controls
├── styles.css   # Layered CSS custom properties, typography/spacing scales, responsive grid
├── app.js       # Bitrate math, duration/size estimator, FFmpeg builder, clipboard and theme logic
└── README.md
```

## Usage

No build step or package manager is needed. Open `index.html` directly in a browser or serve the directory with any static server:

```bash
# Python
python3 -m http.server 8080

# Node
npx serve .
```

## Bitrate and file size formulas

Standard resolutions use calibrated base bitrates; custom resolutions scale linearly from the 1080p reference (`8.0 Mbit/s`):

```text
bitrate = base × fps_factor × quality_factor × codec_factor
```

| Factor | Formula |
| --- | --- |
| `fps_factor` | `(fps / 30) ^ 0.75` (sub-linear scaling matching real encoder behavior) |
| `quality_factor` | `0.2 + (quality / 100) × 1.8` (maps 1 to 100% to a 0.2 to 2.0 multiplier) |
| `codec_factor` | Per-codec efficiency constant (e.g., H.265 `0.55`, AV1 `0.40`, ProRes 422 HQ `5.2`) |

VBR bounds are `minrate = bitrate × 0.5`, `maxrate = bitrate × 1.5`, and `bufsize = maxrate × 2`.

## Hardware encoder mapping

| Base codec | NVIDIA | AMD | Intel |
| --- | --- | --- | --- |
| H.264 / AVC | `h264_nvenc` | `h264_amf` | `h264_qsv` |
| H.265 / HEVC | `hevc_nvenc` | `hevc_amf` | `hevc_qsv` |
| AV1 | `av1_nvenc` | `av1_amf` | `av1_qsv` |
| VP9 | — | — | `vp9_qsv` |
| MPEG-2 | — | — | `mpeg2_qsv` |
| ProRes, DNxHD/HR, RAW | CPU only | CPU only | CPU only |

> [!NOTE]
> When a selected codec does not support hardware encoding on the chosen GPU (or when AV1 hardware encoding is unsupported on the detected GPU generation), the calculator warns you and outputs a CPU encoder command.

## Browser support

Works in current Chrome, Edge, Firefox, and Safari, with progressive enhancement for customizable `<select>` (`appearance: base-select`), `color-scheme`, and `navigator.clipboard`.