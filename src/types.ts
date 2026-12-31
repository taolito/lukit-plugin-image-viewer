export const SUPPORTED_IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "ico",
  "svg",
  "avif",
  "heic",
  "heif",
  "tif",
  "tiff",
  "tga",
  "psd",
  "qoi",
  "pnm",
  "ppm",
  "pgm",
  "pbm",
  "hdr",
  "dng",
  "cr2",
  "nef",
  "arw",
  "raf",
  "orf",
  "rw2",
] as const;

export const RUST_EXTENDED_EXTENSIONS = new Set<string>([
  "psd",
  "tga",
  "qoi",
  "pnm",
  "ppm",
  "pgm",
  "pbm",
  "hdr",
]);

export type SortField = "name" | "mtime" | "size" | "type";
export type SortOrder = "asc" | "desc";
export type DefaultZoomMode = "fit" | "fill" | "actual";
export type WheelBehavior = "zoom" | "navigate";
export type CanvasBackground = "auto" | "dark" | "black" | "checker";
export type ChannelMode = 0 | 1 | 2 | 3 | 4 | 5;
export type ExportFormat = "png" | "jpeg" | "webp" | "bmp" | "qoi" | "tga";

export interface ViewerSettings {
  borderlessOnStartup: boolean;
  alwaysOnTopOnStartup: boolean;
  autoPinWindow: boolean;
  defaultZoomMode: DefaultZoomMode;
  wheelBehavior: WheelBehavior;
  background: CanvasBackground;
  highQualityResampling: boolean;
  showFilmstripByDefault: boolean;
  showInfoHudByDefault: boolean;
  autoCorrectOnLoad: boolean;
  defaultLdcShadows: number;
  defaultLdcHighlights: number;
  defaultSharpness: number;
  sortBy: SortField;
  sortOrder: SortOrder;
  slideshowIntervalSec: number;
  slideshowLoop: boolean;
  confirmBeforeTrash: boolean;
  defaultExportFormat: ExportFormat;
  jpegQuality: number;
  prefetchCount: number;
}

export const DEFAULT_SETTINGS: ViewerSettings = {
  borderlessOnStartup: false,
  alwaysOnTopOnStartup: false,
  autoPinWindow: true,
  defaultZoomMode: "fit",
  wheelBehavior: "zoom",
  background: "auto",
  highQualityResampling: true,
  showFilmstripByDefault: true,
  showInfoHudByDefault: false,
  autoCorrectOnLoad: false,
  defaultLdcShadows: 0,
  defaultLdcHighlights: 0,
  defaultSharpness: 0,
  sortBy: "name",
  sortOrder: "asc",
  slideshowIntervalSec: 3,
  slideshowLoop: true,
  confirmBeforeTrash: false,
  defaultExportFormat: "png",
  jpegQuality: 92,
  prefetchCount: 2,
};

export interface EditParams {
  brightness: number; // -1.0 .. 1.0
  contrast: number; // -1.0 .. 1.0
  gamma: number; // 0.2 .. 3.0
  saturation: number; // -1.0 .. 1.0
  cyanRed: number; // -1.0 .. 1.0
  magentaGreen: number; // -1.0 .. 1.0
  yellowBlue: number; // -1.0 .. 1.0
  ldcShadows: number; // 0.0 .. 1.0
  ldcHighlights: number; // 0.0 .. 1.0
  sharpness: number; // 0.0 .. 2.0
  sharpenRadius: number; // 1.0 .. 3.0
  autoCorrect: boolean; // F5
  landscape: boolean; // L
  channelMode: ChannelMode; // 0=RGBA, 1=Gray, 2=R, 3=G, 4=B, 5=Invert
  rotateSteps: number; // 0 | 1 | 2 | 3 (90 deg CW increments)
  flipH: boolean;
  flipV: boolean;
  freeAngle: number; // -45 .. 45 deg
  perspH: number; // -0.45 .. 0.45
  perspV: number; // -0.45 .. 0.45
  autoCropRotated: boolean;
}

export function createDefaultEditParams(settings?: Partial<ViewerSettings>): EditParams {
  return {
    brightness: 0,
    contrast: 0,
    gamma: 1,
    saturation: 0,
    cyanRed: 0,
    magentaGreen: 0,
    yellowBlue: 0,
    ldcShadows: settings?.defaultLdcShadows ?? 0,
    ldcHighlights: settings?.defaultLdcHighlights ?? 0,
    sharpness: settings?.defaultSharpness ?? 0,
    sharpenRadius: 1.2,
    autoCorrect: settings?.autoCorrectOnLoad ?? false,
    landscape: false,
    channelMode: 0,
    rotateSteps: 0,
    flipH: false,
    flipV: false,
    freeAngle: 0,
    perspH: 0,
    perspV: 0,
    autoCropRotated: true,
  };
}

export function isEditDefault(p: EditParams): boolean {
  return (
    !p.autoCorrect &&
    !p.landscape &&
    p.channelMode === 0 &&
    p.rotateSteps === 0 &&
    !p.flipH &&
    !p.flipV &&
    Math.abs(p.brightness) < 1e-4 &&
    Math.abs(p.contrast) < 1e-4 &&
    Math.abs(p.gamma - 1) < 1e-4 &&
    Math.abs(p.saturation) < 1e-4 &&
    Math.abs(p.cyanRed) < 1e-4 &&
    Math.abs(p.magentaGreen) < 1e-4 &&
    Math.abs(p.yellowBlue) < 1e-4 &&
    p.ldcShadows < 1e-4 &&
    p.ldcHighlights < 1e-4 &&
    p.sharpness < 1e-4 &&
    Math.abs(p.freeAngle) < 1e-3 &&
    Math.abs(p.perspH) < 1e-4 &&
    Math.abs(p.perspV) < 1e-4
  );
}

export interface MediaFileItem {
  path: string;
  name: string;
  ext: string;
  dir: string;
  size: number;
  modifiedAtMs: number;
  fileUrl: string;
  thumbUrl: string | null;
  isClipboard?: boolean;
  dataUrl?: string;
}

export interface RecentFileEntry {
  path: string;
  name: string;
  ext: string;
  dir: string;
  openedAt: number;
}

export interface ExifMetadata {
  format?: string;
  width?: number;
  height?: number;
  bitDepth?: number | null;
  colorType?: string | null;
  orientation?: number;
  fileSize?: number;
  modifiedAtMs?: number;
  make?: string;
  model?: string;
  lens?: string;
  software?: string;
  dateTime?: string;
  exposureTime?: string;
  fNumber?: string;
  iso?: number;
  focalLength?: string;
  focalLength35mm?: number;
  exposureBias?: string;
  meteringMode?: string;
  flash?: string;
  whiteBalance?: string;
  colorSpace?: string;
  artist?: string;
  copyright?: string;
  comment?: string;
  gpsDms?: string;
  gpsLat?: number;
  gpsLon?: number;
  gpsAltitude?: number;
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  meanLuma: number;
  shadowClipPct: number;
  highlightClipPct: number;
  sampledPixels: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PixelProbeInfo {
  imgX: number;
  imgY: number;
  screenX: number;
  screenY: number;
  r: number;
  g: number;
  b: number;
  a: number;
  hex: string;
  rgb: string;
  hsl: string;
}

export interface DecodedGifAnimation {
  width: number;
  height: number;
  frames: Array<{ delayMs: number; rgba: Uint8ClampedArray }>;
}

export interface ViewerLaunchPayload {
  files?: Array<{
    path: string;
    name?: string;
    ext?: string;
    dir?: string;
    fileUrl?: string | null;
    thumbUrl?: string | null;
  }>;
  clipboardDataUrl?: string;
  clipboardName?: string;
  openDialog?: boolean;
}
