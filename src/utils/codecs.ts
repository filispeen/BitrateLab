export type CodecCategory = 'delivery' | 'mezzanine' | 'lossless' | 'uncompressed' | 'custom';

export type ChromaSubsampling = '4:2:0' | '4:2:2' | '4:4:4' | '4:4:4:4';

export type BitDepth = 8 | 10 | 12 | 16;

export type ScalingModel = 'interframe' | 'mezzanine' | 'lossless' | 'uncompressed';

export interface VideoCodecSpec {
  id: string;
  name: string;
  shortName: string;
  standard: string;
  category: CodecCategory;
  scalingModel: ScalingModel;
  /**
   * For interframe codecs: relative bitrate multiplier vs H.264 baseline (1.0).
   * Lower values mean higher compression efficiency (e.g. AV1 = 0.50 uses ~50% of H.264 bitrate).
   */
  efficiencyFactor: number;
  /**
   * For mezzanine codecs: reference bitrate in Mbps at 1920x1080 @ 29.97 fps.
   * Scales linearly with pixel count and framerate.
   */
  referenceMbps1080p30?: number;
  /**
   * For lossless codecs: typical compression ratio relative to uncompressed video
   * (e.g. 0.42 means ~42% of raw size, ~2.4:1 compression).
   */
  losslessRatio?: number;
  defaultChroma: ChromaSubsampling;
  defaultBitDepth: BitDepth;
  ffmpegEncoder: string;
  /** Whether the FFmpeg encoder supports -maxrate alongside -b:v */
  supportsMaxrate: boolean;
  defaultContainer: string;
  notes: string;
}

export const ENCODERS_WITHOUT_MAXRATE = new Set([
  'libsvtav1',
  'librav1e',
  'libvvenc',
  'libxeve',
  'libtheora',
  'libxavs',
  'libxavs2',
  'prores',
  'prores_ks',
  'prores_aw',
  'dnxhd',
  'mjpeg',
  'ffv1',
  'huffyuv',
  'ffvhuff',
  'utvideo',
  'rawvideo',
  'copy',
  'png',
  'gif',
  'bmp',
  'webp',
  'libwebp',
]);

export function encoderSupportsMaxrate(ffmpegEncoder: string): boolean {
  const primaryToken = ffmpegEncoder.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!primaryToken) return false;
  return !ENCODERS_WITHOUT_MAXRATE.has(primaryToken);
}

export interface ResolutionPreset {
  id: string;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  group: 'standard' | 'cinema' | 'vertical' | 'ultrawide';
}

export interface FrameratePreset {
  label: string;
  value: number;
}

export interface AudioPreset {
  id: string;
  label: string;
  bitrateKbps: number;
  codecFlag: string;
}

export interface ContainerPreset {
  id: string;
  label: string;
  ext: string;
  overheadPercent: number;
}

export const VIDEO_CODECS: VideoCodecSpec[] = [
  // Delivery / Streaming (Inter-frame)
  {
    id: 'h264',
    name: 'H.264 / AVC',
    shortName: 'H.264',
    standard: 'MPEG-4 Part 10',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 1.0,
    defaultChroma: '4:2:0',
    defaultBitDepth: 8,
    ffmpegEncoder: 'libx264',
    supportsMaxrate: true,
    defaultContainer: 'mp4',
    notes: 'Universal hardware decoding baseline for web, broadcast, and mobile delivery.',
  },
  {
    id: 'h265',
    name: 'H.265 / HEVC',
    shortName: 'H.265',
    standard: 'MPEG-H Part 2',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 0.65,
    defaultChroma: '4:2:0',
    defaultBitDepth: 10,
    ffmpegEncoder: 'libx265',
    supportsMaxrate: true,
    defaultContainer: 'mp4',
    notes: 'Approx. 35% bitrate reduction over H.264; standard for 4K UHD and HDR streaming.',
  },
  {
    id: 'av1',
    name: 'AV1',
    shortName: 'AV1',
    standard: 'AOMedia Video 1',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 0.5,
    defaultChroma: '4:2:0',
    defaultBitDepth: 10,
    ffmpegEncoder: 'libsvtav1',
    supportsMaxrate: false,
    defaultContainer: 'mp4',
    notes: 'Royalty-free next-gen codec achieving ~50% bitrate savings vs H.264 at equal visual fidelity.',
  },
  {
    id: 'vp9',
    name: 'VP9',
    shortName: 'VP9',
    standard: 'WebM / Google',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 0.7,
    defaultChroma: '4:2:0',
    defaultBitDepth: 8,
    ffmpegEncoder: 'libvpx-vp9',
    supportsMaxrate: true,
    defaultContainer: 'webm',
    notes: 'Open web video codec widely deployed for 1440p and 4K browser streaming.',
  },
  {
    id: 'vvc',
    name: 'H.266 / VVC',
    shortName: 'H.266',
    standard: 'Versatile Video Coding',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 0.42,
    defaultChroma: '4:2:0',
    defaultBitDepth: 10,
    ffmpegEncoder: 'libvvenc',
    supportsMaxrate: false,
    defaultContainer: 'mp4',
    notes: 'Successor to HEVC targeting ~35% lower bitrate than H.265 for 4K/8K distribution.',
  },
  {
    id: 'vp8',
    name: 'VP8',
    shortName: 'VP8',
    standard: 'WebM Legacy',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 1.25,
    defaultChroma: '4:2:0',
    defaultBitDepth: 8,
    ffmpegEncoder: 'libvpx',
    supportsMaxrate: true,
    defaultContainer: 'webm',
    notes: 'Legacy royalty-free codec still used in WebRTC real-time communication fallbacks.',
  },
  {
    id: 'mpeg2',
    name: 'MPEG-2 Video',
    shortName: 'MPEG-2',
    standard: 'H.262 / DVD / ATSC',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 2.1,
    defaultChroma: '4:2:0',
    defaultBitDepth: 8,
    ffmpegEncoder: 'mpeg2video',
    supportsMaxrate: true,
    defaultContainer: 'ts',
    notes: 'Legacy broadcast and optical disc standard requiring roughly 2.1x H.264 bitrate.',
  },
  {
    id: 'mpeg4',
    name: 'MPEG-4 Part 2',
    shortName: 'MPEG-4',
    standard: 'Xvid / DivX',
    category: 'delivery',
    scalingModel: 'interframe',
    efficiencyFactor: 1.45,
    defaultChroma: '4:2:0',
    defaultBitDepth: 8,
    ffmpegEncoder: 'mpeg4',
    supportsMaxrate: true,
    defaultContainer: 'mp4',
    notes: 'Pre-AVC codec used in older media players and legacy archival pipelines.',
  },

  // Mezzanine / Editing (Intra-frame, linear pixel * fps scaling)
  {
    id: 'prores_proxy',
    name: 'Apple ProRes 422 Proxy',
    shortName: 'ProRes Proxy',
    standard: 'Intra-frame 10-bit',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 4.5,
    referenceMbps1080p30: 45,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'prores_ks -profile:v 0',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Lightweight offline editing proxy (45 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'prores_lt',
    name: 'Apple ProRes 422 LT',
    shortName: 'ProRes LT',
    standard: 'Intra-frame 10-bit',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 10.2,
    referenceMbps1080p30: 102,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'prores_ks -profile:v 1',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Balanced broadcast and multi-cam editing codec (102 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'prores_422',
    name: 'Apple ProRes 422',
    shortName: 'ProRes 422',
    standard: 'Intra-frame 10-bit',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 14.7,
    referenceMbps1080p30: 147,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'prores_ks -profile:v 2',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Industry-standard mezzanine codec for editing and mastering (147 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'prores_hq',
    name: 'Apple ProRes 422 HQ',
    shortName: 'ProRes HQ',
    standard: 'Intra-frame 10-bit',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 22.0,
    referenceMbps1080p30: 220,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'prores_ks -profile:v 3',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'High-bitrate finishing format preserving fine film grain (220 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'prores_4444',
    name: 'Apple ProRes 4444',
    shortName: 'ProRes 4444',
    standard: 'Intra-frame 12-bit + Alpha',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 33.0,
    referenceMbps1080p30: 330,
    defaultChroma: '4:4:4',
    defaultBitDepth: 12,
    ffmpegEncoder: 'prores_ks -profile:v 4',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Full chroma resolution VFX and color grading master (330 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'dnxhr_sq',
    name: 'Avid DNxHR SQ',
    shortName: 'DNxHR SQ',
    standard: 'VC-3 Standard Quality',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 14.5,
    referenceMbps1080p30: 145,
    defaultChroma: '4:2:2',
    defaultBitDepth: 8,
    ffmpegEncoder: 'dnxhd -profile:v dnxhr_sq',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Resolution-independent Avid delivery and editing tier (145 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'dnxhr_hqx',
    name: 'Avid DNxHR HQX',
    shortName: 'DNxHR HQX',
    standard: 'VC-3 10/12-bit High Quality',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 22.0,
    referenceMbps1080p30: 220,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'dnxhd -profile:v dnxhr_hqx',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Broadcast-grade 10-bit UHD/4K mastering codec (220 Mbps at 1080p 29.97fps).',
  },
  {
    id: 'mjpeg',
    name: 'Motion JPEG (MJPEG)',
    shortName: 'MJPEG',
    standard: 'Intra-frame DCT',
    category: 'mezzanine',
    scalingModel: 'mezzanine',
    efficiencyFactor: 12.0,
    referenceMbps1080p30: 120,
    defaultChroma: '4:2:2',
    defaultBitDepth: 8,
    ffmpegEncoder: 'mjpeg -q:v 3',
    supportsMaxrate: false,
    defaultContainer: 'mov',
    notes: 'Frame-by-frame JPEG compression for low-latency capture and camera streams.',
  },

  // Lossless & Uncompressed
  {
    id: 'ffv1',
    name: 'FFV1 (Lossless)',
    shortName: 'FFV1',
    standard: 'Mathematically Lossless',
    category: 'lossless',
    scalingModel: 'lossless',
    efficiencyFactor: 1.0,
    losslessRatio: 0.42,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'ffv1 -level 3',
    supportsMaxrate: false,
    defaultContainer: 'mkv',
    notes: 'Archival mathematically lossless codec averaging ~42% of raw uncompressed data rate.',
  },
  {
    id: 'uncompressed',
    name: 'Uncompressed Raw Video',
    shortName: 'Raw Uncomp.',
    standard: 'Exact Pixel Stream',
    category: 'uncompressed',
    scalingModel: 'uncompressed',
    efficiencyFactor: 1.0,
    defaultChroma: '4:2:2',
    defaultBitDepth: 10,
    ffmpegEncoder: 'rawvideo',
    supportsMaxrate: false,
    defaultContainer: 'raw',
    notes: 'Exact mathematical data rate: Width x Height x FPS x Chroma Factor x Bit Depth.',
  },
];

export const RESOLUTION_PRESETS: ResolutionPreset[] = [
  { id: '360p', label: '360p (640x360)', shortLabel: '360p', width: 640, height: 360, group: 'standard' },
  { id: '480p', label: '480p SD (854x480)', shortLabel: '480p', width: 854, height: 480, group: 'standard' },
  { id: '720p', label: '720p HD (1280x720)', shortLabel: '720p', width: 1280, height: 720, group: 'standard' },
  { id: '1080p', label: '1080p FHD (1920x1080)', shortLabel: '1080p', width: 1920, height: 1080, group: 'standard' },
  { id: '1440p', label: '1440p QHD (2560x1440)', shortLabel: '1440p', width: 2560, height: 1440, group: 'standard' },
  { id: '4k_uhd', label: '4K UHD (3840x2160)', shortLabel: '4K UHD', width: 3840, height: 2160, group: 'standard' },
  { id: '4k_dci', label: '4K DCI (4096x2160)', shortLabel: '4K DCI', width: 4096, height: 2160, group: 'cinema' },
  { id: '6k', label: '6K Cinema (6144x3160)', shortLabel: '6K', width: 6144, height: 3160, group: 'cinema' },
  { id: '8k_uhd', label: '8K UHD (7680x4320)', shortLabel: '8K UHD', width: 7680, height: 4320, group: 'standard' },
  { id: 'vertical_1080', label: 'Vertical 9:16 (1080x1920)', shortLabel: '9:16 FHD', width: 1080, height: 1920, group: 'vertical' },
  { id: 'ultrawide', label: 'Ultrawide 21:9 (3440x1440)', shortLabel: '21:9 QHD', width: 3440, height: 1440, group: 'ultrawide' },
];

export const FRAMERATE_PRESETS: FrameratePreset[] = [
  { label: '23.976', value: 23.976 },
  { label: '24', value: 24 },
  { label: '25', value: 25 },
  { label: '29.97', value: 29.97 },
  { label: '30', value: 30 },
  { label: '50', value: 50 },
  { label: '59.94', value: 59.94 },
  { label: '60', value: 60 },
  { label: '120', value: 120 },
  { label: '240', value: 240 },
];

export const AUDIO_PRESETS: AudioPreset[] = [
  { id: 'none', label: 'No Audio (0 kbps)', bitrateKbps: 0, codecFlag: '-an' },
  { id: 'opus_96', label: 'Opus 96 kbps (Voice / Web)', bitrateKbps: 96, codecFlag: '-c:a libopus -b:a 96k' },
  { id: 'aac_128', label: 'AAC 128 kbps (Standard Stereo)', bitrateKbps: 128, codecFlag: '-c:a aac -b:a 128k' },
  { id: 'aac_192', label: 'AAC 192 kbps (High Stereo)', bitrateKbps: 192, codecFlag: '-c:a aac -b:a 192k' },
  { id: 'aac_320', label: 'AAC 320 kbps (Mastering Stereo)', bitrateKbps: 320, codecFlag: '-c:a aac -b:a 320k' },
  { id: 'ac3_640', label: 'Dolby Digital 5.1 (640 kbps)', bitrateKbps: 640, codecFlag: '-c:a ac3 -b:a 640k' },
  { id: 'pcm_16', label: 'PCM 16-bit 48kHz (1536 kbps)', bitrateKbps: 1536, codecFlag: '-c:a pcm_s16le' },
  { id: 'pcm_24', label: 'PCM 24-bit 48kHz (2304 kbps)', bitrateKbps: 2304, codecFlag: '-c:a pcm_s24le' },
];

export const CONTAINER_PRESETS: ContainerPreset[] = [
  { id: 'mp4', label: 'MP4 / M4V (~1.5%)', ext: 'mp4', overheadPercent: 1.5 },
  { id: 'mkv', label: 'MKV / Matroska (~1.0%)', ext: 'mkv', overheadPercent: 1.0 },
  { id: 'webm', label: 'WebM (~1.0%)', ext: 'webm', overheadPercent: 1.0 },
  { id: 'mov', label: 'QuickTime MOV (~1.5%)', ext: 'mov', overheadPercent: 1.5 },
  { id: 'ts', label: 'MPEG-TS Broadcast (~6.0%)', ext: 'ts', overheadPercent: 6.0 },
  { id: 'raw', label: 'Raw Elementary (0%)', ext: 'raw', overheadPercent: 0 },
];

export const MOTION_PRESETS = [
  { id: 'static', label: 'Low', description: 'Screencasts, slides, talking head', factor: 1.0 },
  { id: 'medium', label: 'Medium', description: 'Cinema, documentaries, general video', factor: 2.0 },
  { id: 'high', label: 'High', description: 'Sports, esports, fast handheld motion', factor: 3.5 },
  { id: 'extreme', label: 'Extreme', description: 'Confetti, rain, heavy film grain', factor: 5.0 },
] as const;

export function getCodecById(id: string): VideoCodecSpec | undefined {
  return VIDEO_CODECS.find((c) => c.id === id);
}
