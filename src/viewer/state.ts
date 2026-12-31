import type { OcrResult } from "@taolito/lukit-plugin-sdk";
import {
  createDefaultEditParams,
  DEFAULT_SETTINGS,
  type CropRect,
  type DecodedGifAnimation,
  type EditParams,
  type ExifMetadata,
  type HistogramData,
  type MediaFileItem,
  type PixelProbeInfo,
  type ViewerSettings,
} from "../types";

export interface LoadedImageAsset {
  key: string;
  naturalWidth: number;
  naturalHeight: number;
  /** Full-resolution original canvas (source of truth for 1:1 view & lossless export) */
  fullCanvas: HTMLCanvasElement;
  /** Working preview ImageData (max 1920px long edge) for 60fps interactive Rust WASM DSP */
  previewData: ImageData;
  /** Optional multi-frame GIF decoded by Rust WASM */
  gif: DecodedGifAnimation | null;
  /** Format badge (e.g. "JPEG", "PSD", "HEIC", "GIF") */
  formatLabel: string;
  /** Decoded via Rust WASM extended decoder */
  decodedByRust: boolean;
}

export interface EditSnapshot {
  params: EditParams;
  crop: CropRect | null;
}

export interface ViewerState {
  settings: ViewerSettings;
  playlist: MediaFileItem[];
  currentIndex: number;
  watchedDir: string | null;

  asset: LoadedImageAsset | null;
  /** Current processed canvas after geometry + crop + Rust WASM DSP */
  displayCanvas: HTMLCanvasElement | null;
  /** Original (rotated/flipped/cropped only, without DSP) canvas for Before/After comparison */
  originalCompareCanvas: HTMLCanvasElement | null;
  metadata: ExifMetadata;
  histogram: HistogramData | null;

  edit: EditParams;
  appliedCrop: CropRect | null;
  undoStack: EditSnapshot[];
  redoStack: EditSnapshot[];

  // Viewport transform
  zoom: number; // display scale in logical CSS px per image px
  fitZoom: number;
  zoomMode: "fit" | "fill" | "actual" | "custom";
  panX: number; // offset from viewport center in CSS px
  panY: number;

  // Interactive modes & HUD panels
  borderless: boolean;
  alwaysOnTop: boolean;
  pinned: boolean;
  fullscreen: boolean;
  maximized: boolean;
  showProcessing: boolean;
  showInfoHud: boolean;
  showFilmstrip: boolean;
  showCompareSplit: boolean;
  compareSplitRatio: number; // 0.05..0.95
  peekOriginal: boolean;
  showGridOverlay: boolean;

  cropActive: boolean;
  cropDraft: CropRect | null;
  cropAspect: "free" | "orig" | "1:1" | "4:3" | "16:9" | "3:2";

  pickerActive: boolean;
  pixelProbe: PixelProbeInfo | null;

  ocrActive: boolean;
  ocrLoading: boolean;
  ocrResult: OcrResult | null;

  // Slideshow & GIF animation
  slideshowActive: boolean;
  gifPlaying: boolean;
  gifFrameIndex: number;
  gifSpeed: number;

  // Inline modal dialogs & transient feedback
  activeModal: "none" | "rename" | "saveAs" | "shortcuts" | "trashConfirm";
  loading: boolean;
  errorMessage: string | null;
  toastText: string | null;
  toastTimer: number | null;
}

export function createInitialViewerState(): ViewerState {
  return {
    settings: { ...DEFAULT_SETTINGS },
    playlist: [],
    currentIndex: -1,
    watchedDir: null,
    asset: null,
    displayCanvas: null,
    originalCompareCanvas: null,
    metadata: {},
    histogram: null,
    edit: createDefaultEditParams(DEFAULT_SETTINGS),
    appliedCrop: null,
    undoStack: [],
    redoStack: [],
    zoom: 1,
    fitZoom: 1,
    zoomMode: "fit",
    panX: 0,
    panY: 0,
    borderless: false,
    alwaysOnTop: false,
    pinned: true,
    fullscreen: false,
    maximized: false,
    showProcessing: false,
    showInfoHud: false,
    showFilmstrip: true,
    showCompareSplit: false,
    compareSplitRatio: 0.5,
    peekOriginal: false,
    showGridOverlay: false,
    cropActive: false,
    cropDraft: null,
    cropAspect: "free",
    pickerActive: false,
    pixelProbe: null,
    ocrActive: false,
    ocrLoading: false,
    ocrResult: null,
    slideshowActive: false,
    gifPlaying: true,
    gifFrameIndex: 0,
    gifSpeed: 1,
    activeModal: "none",
    loading: false,
    errorMessage: null,
    toastText: null,
    toastTimer: null,
  };
}

export function pushUndoSnapshot(state: ViewerState): void {
  state.undoStack.push({
    params: { ...state.edit },
    crop: state.appliedCrop ? { ...state.appliedCrop } : null,
  });
  if (state.undoStack.length > 40) {
    state.undoStack.shift();
  }
  state.redoStack = [];
}

export function currentFile(state: ViewerState): MediaFileItem | null {
  if (state.currentIndex < 0 || state.currentIndex >= state.playlist.length) {
    return null;
  }
  return state.playlist[state.currentIndex];
}

export function effectiveImageSize(state: ViewerState): { w: number; h: number } {
  const c = state.displayCanvas;
  if (c && c.width > 0 && c.height > 0) {
    return { w: c.width, h: c.height };
  }
  if (state.asset) {
    return { w: state.asset.naturalWidth, h: state.asset.naturalHeight };
  }
  return { w: 1, h: 1 };
}

export function computeFitZoom(
  stageW: number,
  stageH: number,
  imgW: number,
  imgH: number,
  mode: "fit" | "fill" | "actual"
): number {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  if (mode === "actual") {
    return 1 / dpr;
  }
  const padW = Math.max(80, stageW - 24);
  const padH = Math.max(80, stageH - 24);
  const sx = padW / Math.max(1, imgW);
  const sy = padH / Math.max(1, imgH);
  if (mode === "fill") {
    return Math.max(sx, sy);
  }
  return Math.min(sx, sy, 1);
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function rgbToHslString(r: number, g: number, b: number): string {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rf) h = ((gf - bf) / d + (gf < bf ? 6 : 0)) / 6;
    else if (max === gf) h = ((bf - rf) / d + 2) / 6;
    else h = ((rf - gf) / d + 4) / 6;
  }
  return `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}
