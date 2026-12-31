import type { LukitClient } from "@taolito/lukit-plugin-sdk";
import {
  isEditDefault,
  type CropRect,
  type EditParams,
  type ExportFormat,
} from "../types";
import { uint8ToBase64 } from "../sdk";
import {
  wasmComputeHistogram,
  wasmEncodeImage,
  wasmProcessImageData,
  wasmTransformRotateFlip,
} from "../wasm-bridge";
import type { LoadedImageAsset, ViewerState } from "./state";

function imageDataToCanvas(imgData: ImageData): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = imgData.width;
  c.height = imgData.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.putImageData(imgData, 0, 0);
  return c;
}

function cropCanvas(src: HTMLCanvasElement, crop: CropRect | null): ImageData {
  const ctx = src.getContext("2d", { willReadFrequently: true })!;
  if (!crop) {
    return ctx.getImageData(0, 0, src.width, src.height);
  }
  const sx = Math.max(0, Math.min(src.width - 1, Math.round(crop.x)));
  const sy = Math.max(0, Math.min(src.height - 1, Math.round(crop.y)));
  const sw = Math.max(1, Math.min(src.width - sx, Math.round(crop.w)));
  const sh = Math.max(1, Math.min(src.height - sy, Math.round(crop.h)));
  return ctx.getImageData(sx, sy, sw, sh);
}

function scaleCropToTarget(
  crop: CropRect | null,
  fromW: number,
  fromH: number,
  toW: number,
  toH: number
): CropRect | null {
  if (!crop) return null;
  const rx = toW / Math.max(1, fromW);
  const ry = toH / Math.max(1, fromH);
  return {
    x: Math.round(crop.x * rx),
    y: Math.round(crop.y * ry),
    w: Math.max(1, Math.round(crop.w * rx)),
    h: Math.max(1, Math.round(crop.h * ry)),
  };
}

/**
 * Rebuild displayCanvas & originalCompareCanvas from asset + edit params + crop.
 * Uses the preview ImageData for interactive 60fps DSP (or full resolution when untouched / small).
 */
export async function runViewerPipeline(
  state: ViewerState,
  opts?: { fullRes?: boolean; updateHistogram?: boolean }
): Promise<void> {
  const asset = state.asset;
  if (!asset) {
    state.displayCanvas = null;
    state.originalCompareCanvas = null;
    state.histogram = null;
    return;
  }

  const edit = state.edit;
  const untouched = isEditDefault(edit) && !state.appliedCrop;

  // Multi-frame GIF active frame source
  let sourceImageData: ImageData | null = null;
  if (asset.gif && asset.gif.frames.length > 0) {
    const idx = Math.max(0, Math.min(asset.gif.frames.length - 1, state.gifFrameIndex));
    const frame = asset.gif.frames[idx];
    sourceImageData = new ImageData(
      new Uint8ClampedArray(frame.rgba),
      asset.gif.width,
      asset.gif.height
    );
  }

  // Ultra-fast zero-copy path when image is untouched and not an animated GIF frame
  if (untouched && !sourceImageData) {
    state.displayCanvas = asset.fullCanvas;
    state.originalCompareCanvas = asset.fullCanvas;
    if (opts?.updateHistogram || state.showProcessing || state.showInfoHud) {
      state.histogram = await wasmComputeHistogram(asset.previewData).catch(() => null);
    }
    return;
  }

  // Choose base source: full-res when requested or small, preview for smooth real-time DSP
  let baseData: ImageData;
  if (sourceImageData) {
    baseData = sourceImageData;
  } else if (
    opts?.fullRes ||
    Math.max(asset.naturalWidth, asset.naturalHeight) <= 1920
  ) {
    const ctx = asset.fullCanvas.getContext("2d", { willReadFrequently: true })!;
    baseData = ctx.getImageData(0, 0, asset.fullCanvas.width, asset.fullCanvas.height);
  } else {
    baseData = asset.previewData;
  }

  // 1. Rotate 90° steps & Flip via Rust WASM
  const oriented = await wasmTransformRotateFlip(
    baseData,
    edit.rotateSteps,
    edit.flipH,
    edit.flipV
  );

  // 2. Apply crop if present (crop coordinates are in oriented preview space)
  let baseCanvas = imageDataToCanvas(oriented);
  let croppedData: ImageData;
  if (state.appliedCrop) {
    const scaledCrop = scaleCropToTarget(
      state.appliedCrop,
      asset.previewData.width > 0
        ? edit.rotateSteps % 2 === 1
          ? asset.previewData.height
          : asset.previewData.width
        : oriented.width,
      asset.previewData.height > 0
        ? edit.rotateSteps % 2 === 1
          ? asset.previewData.width
          : asset.previewData.height
        : oriented.height,
      oriented.width,
      oriented.height
    );
    croppedData = cropCanvas(baseCanvas, scaledCrop);
    baseCanvas = imageDataToCanvas(croppedData);
  } else {
    croppedData = oriented;
  }

  state.originalCompareCanvas = baseCanvas;

  // 3. Apply Rust WASM Free-Rotation / Perspective + Real-Time JPEGView DSP
  const needDspOrGeo =
    edit.autoCorrect ||
    edit.landscape ||
    edit.channelMode !== 0 ||
    Math.abs(edit.brightness) > 1e-4 ||
    Math.abs(edit.contrast) > 1e-4 ||
    Math.abs(edit.gamma - 1) > 1e-4 ||
    Math.abs(edit.saturation) > 1e-4 ||
    Math.abs(edit.cyanRed) > 1e-4 ||
    Math.abs(edit.magentaGreen) > 1e-4 ||
    Math.abs(edit.yellowBlue) > 1e-4 ||
    edit.ldcShadows > 1e-4 ||
    edit.ldcHighlights > 1e-4 ||
    edit.sharpness > 1e-4 ||
    Math.abs(edit.freeAngle) > 1e-3 ||
    Math.abs(edit.perspH) > 1e-4 ||
    Math.abs(edit.perspV) > 1e-4;

  if (needDspOrGeo) {
    const processed = await wasmProcessImageData(croppedData, edit);
    state.displayCanvas = imageDataToCanvas(processed);
    if (opts?.updateHistogram || state.showProcessing || state.showInfoHud) {
      state.histogram = await wasmComputeHistogram(processed).catch(() => null);
    }
  } else {
    state.displayCanvas = baseCanvas;
    if (opts?.updateHistogram || state.showProcessing || state.showInfoHud) {
      state.histogram = await wasmComputeHistogram(croppedData).catch(() => null);
    }
  }
}

/** Render full-resolution edited canvas for lossless export or clipboard copy. */
export async function renderFullResExportCanvas(
  asset: LoadedImageAsset,
  edit: EditParams,
  appliedCrop: CropRect | null,
  gifFrameIndex: number
): Promise<HTMLCanvasElement> {
  let fullData: ImageData;
  if (asset.gif && asset.gif.frames.length > 0) {
    const idx = Math.max(0, Math.min(asset.gif.frames.length - 1, gifFrameIndex));
    fullData = new ImageData(
      new Uint8ClampedArray(asset.gif.frames[idx].rgba),
      asset.gif.width,
      asset.gif.height
    );
  } else {
    const ctx = asset.fullCanvas.getContext("2d", { willReadFrequently: true })!;
    fullData = ctx.getImageData(0, 0, asset.fullCanvas.width, asset.fullCanvas.height);
  }

  const oriented = await wasmTransformRotateFlip(
    fullData,
    edit.rotateSteps,
    edit.flipH,
    edit.flipV
  );
  let workCanvas = imageDataToCanvas(oriented);
  let croppedData = oriented;

  if (appliedCrop) {
    const previewW = edit.rotateSteps % 2 === 1 ? asset.previewData.height : asset.previewData.width;
    const previewH = edit.rotateSteps % 2 === 1 ? asset.previewData.width : asset.previewData.height;
    const scaled = scaleCropToTarget(
      appliedCrop,
      previewW,
      previewH,
      oriented.width,
      oriented.height
    );
    croppedData = cropCanvas(workCanvas, scaled);
    workCanvas = imageDataToCanvas(croppedData);
  }

  const processed = await wasmProcessImageData(croppedData, edit);
  return imageDataToCanvas(processed);
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`编码 ${mime} 失败`));
      },
      mime,
      quality
    );
  });
}

export async function exportImageToBase64(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  jpegQuality: number
): Promise<{ base64: string; ext: string }> {
  if (format === "bmp" || format === "qoi" || format === "tga") {
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const bytes = await wasmEncodeImage(imgData, format);
    return { base64: uint8ToBase64(bytes), ext: format };
  }

  const mime =
    format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
  const quality = format === "png" ? undefined : Math.max(0.1, Math.min(1, jpegQuality / 100));
  const blob = await canvasToBlobAsync(canvas, mime, quality);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    base64: uint8ToBase64(bytes),
    ext: format === "jpeg" ? "jpg" : format,
  };
}

export async function saveImageViaDialog(
  lukit: LukitClient,
  state: ViewerState,
  format: ExportFormat,
  jpegQuality: number
): Promise<{ saved: boolean; path?: string }> {
  const asset = state.asset;
  if (!asset) return { saved: false };

  const cur = state.playlist[state.currentIndex];
  const stem = (cur?.name ?? "image").replace(/\.[^.]+$/, "");
  const ext = format === "jpeg" ? "jpg" : format;
  const defaultName = `${stem}_edited.${ext}`;

  const canvas = await renderFullResExportCanvas(
    asset,
    state.edit,
    state.appliedCrop,
    state.gifFrameIndex
  );
  const { base64 } = await exportImageToBase64(canvas, format, jpegQuality);

  const res = await lukit.dialog.saveFile({
    title: "另存为图片",
    defaultName,
    base64,
    filters: [
      { name: `${ext.toUpperCase()} 图片`, extensions: [ext] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  return { saved: !res.canceled, path: res.path };
}
