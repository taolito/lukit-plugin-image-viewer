import type { LukitClient } from "@taolito/lukit-plugin-sdk";
import {
  RUST_EXTENDED_EXTENSIONS,
  type ExifMetadata,
  type MediaFileItem,
} from "../types";
import {
  wasmDecodeExtendedImage,
  wasmDecodeGif,
  wasmParseExif,
} from "../wasm-bridge";
import type { LoadedImageAsset } from "./state";

const MAX_PREVIEW_DIM = 1920;
const ASSET_CACHE_LIMIT = 6;

const assetCache = new Map<string, LoadedImageAsset>();
const inflightLoads = new Map<string, Promise<LoadedImageAsset>>();

function touchCache(key: string, asset: LoadedImageAsset): void {
  assetCache.delete(key);
  assetCache.set(key, asset);
  while (assetCache.size > ASSET_CACHE_LIMIT) {
    const oldestKey = assetCache.keys().next().value;
    if (oldestKey === undefined) break;
    assetCache.delete(oldestKey);
  }
}

export function clearImageLoaderCache(): void {
  assetCache.clear();
}

export function evictCachedAsset(key: string): void {
  assetCache.delete(key);
}

function buildPreviewImageData(fullCanvas: HTMLCanvasElement): ImageData {
  const sw = Math.max(1, fullCanvas.width);
  const sh = Math.max(1, fullCanvas.height);
  const maxDim = Math.max(sw, sh);
  if (maxDim <= MAX_PREVIEW_DIM) {
    const ctx = fullCanvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      return ctx.getImageData(0, 0, sw, sh);
    }
  }
  const scale = MAX_PREVIEW_DIM / maxDim;
  const pw = Math.max(1, Math.round(sw * scale));
  const ph = Math.max(1, Math.round(sh * scale));
  const tmp = document.createElement("canvas");
  tmp.width = pw;
  tmp.height = ph;
  const ctx = tmp.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(fullCanvas, 0, 0, sw, sh, 0, 0, pw, ph);
  return ctx.getImageData(0, 0, pw, ph);
}

function imageDataToCanvas(imgData: ImageData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = imgData.width;
  canvas.height = imgData.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function loadHtmlImage(srcUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("浏览器原生解码失败"));
    img.src = srcUrl;
  });
}

function htmlImageToCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const w = Math.max(1, img.naturalWidth || img.width || 1);
  const h = Math.max(1, img.naturalHeight || img.height || 1);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

async function fetchRawBytes(url: string, rangeEnd?: number): Promise<Uint8Array> {
  const headers: Record<string, string> = {};
  if (typeof rangeEnd === "number") {
    headers["Range"] = `bytes=0-${rangeEnd}`;
  }
  const resp = await fetch(url, { headers });
  if (!resp.ok && resp.status !== 206) {
    throw new Error(`读取图片数据失败 (HTTP ${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

async function decodeFileToAsset(item: MediaFileItem): Promise<LoadedImageAsset> {
  const srcUrl = item.dataUrl || item.fileUrl;
  if (!srcUrl) {
    throw new Error("无效的图片地址");
  }
  const ext = item.ext.toLowerCase();

  // 1. Formats decoded directly by our Pure-Rust WASM engine (PSD / TGA / QOI / PNM / HDR)
  if (RUST_EXTENDED_EXTENSIONS.has(ext)) {
    const raw = await fetchRawBytes(srcUrl);
    const decoded = await wasmDecodeExtendedImage(raw, ext);
    if (!decoded) {
      throw new Error(`Rust 解码器无法解析该 ${ext.toUpperCase()} 文件（可能为不支持的位深或已损坏）`);
    }
    const fullCanvas = imageDataToCanvas(decoded);
    const previewData =
      Math.max(decoded.width, decoded.height) <= MAX_PREVIEW_DIM
        ? decoded
        : buildPreviewImageData(fullCanvas);
    return {
      key: item.path,
      naturalWidth: decoded.width,
      naturalHeight: decoded.height,
      fullCanvas,
      previewData,
      gif: null,
      formatLabel: ext.toUpperCase(),
      decodedByRust: true,
    };
  }

  // 2. GIF: decode multi-frame animation in Rust WASM for true play/pause/frame-stepping & DSP!
  if (ext === "gif" && !item.isClipboard) {
    try {
      const raw = await fetchRawBytes(srcUrl);
      const gif = await wasmDecodeGif(raw, 300);
      if (gif && gif.frames.length > 0) {
        const first = new ImageData(new Uint8ClampedArray(gif.frames[0].rgba), gif.width, gif.height);
        const fullCanvas = imageDataToCanvas(first);
        const previewData = buildPreviewImageData(fullCanvas);
        return {
          key: item.path,
          naturalWidth: gif.width,
          naturalHeight: gif.height,
          fullCanvas,
          previewData,
          gif: gif.frames.length > 1 ? gif : null,
          formatLabel: gif.frames.length > 1 ? `GIF (${gif.frames.length}f)` : "GIF",
          decodedByRust: true,
        };
      }
    } catch {
      // Fallback to native WebView2 decode
    }
  }

  // 3. Native WebView2 / Host WIC-transcoded fast path (PNG/JPEG/WebP/AVIF/SVG/HEIC/TIFF/RAW/BMP/ICO)
  try {
    const img = await loadHtmlImage(srcUrl);
    const fullCanvas = htmlImageToCanvas(img);
    const previewData = buildPreviewImageData(fullCanvas);
    return {
      key: item.path,
      naturalWidth: fullCanvas.width,
      naturalHeight: fullCanvas.height,
      fullCanvas,
      previewData,
      gif: null,
      formatLabel: (ext || "IMG").toUpperCase(),
      decodedByRust: false,
    };
  } catch (nativeErr) {
    // Final fallback: attempt Rust WASM auto-detect in case extension was mislabeled
    try {
      const raw = await fetchRawBytes(srcUrl);
      const decoded = await wasmDecodeExtendedImage(raw, ext);
      if (decoded) {
        const fullCanvas = imageDataToCanvas(decoded);
        return {
          key: item.path,
          naturalWidth: decoded.width,
          naturalHeight: decoded.height,
          fullCanvas,
          previewData: buildPreviewImageData(fullCanvas),
          gif: null,
          formatLabel: (ext || "RAW").toUpperCase(),
          decodedByRust: true,
        };
      }
    } catch {
      // ignore fallback error
    }
    throw nativeErr instanceof Error ? nativeErr : new Error("无法解码此图片");
  }
}

export async function loadImageAsset(item: MediaFileItem): Promise<LoadedImageAsset> {
  const cached = assetCache.get(item.path);
  if (cached) {
    touchCache(item.path, cached);
    return cached;
  }
  const existing = inflightLoads.get(item.path);
  if (existing) return existing;

  const task = decodeFileToAsset(item)
    .then((asset) => {
      touchCache(item.path, asset);
      return asset;
    })
    .finally(() => {
      inflightLoads.delete(item.path);
    });

  inflightLoads.set(item.path, task);
  return task;
}

/** Pre-warm adjacent images in the folder playlist (JPEGView-style zero-latency navigation). */
export function prefetchNeighbors(
  playlist: MediaFileItem[],
  currentIndex: number,
  radius: number
): void {
  if (playlist.length <= 1 || radius <= 0) return;
  const targets: MediaFileItem[] = [];
  for (let offset = 1; offset <= radius; offset++) {
    const nextIdx = (currentIndex + offset) % playlist.length;
    const prevIdx = (currentIndex - offset + playlist.length) % playlist.length;
    if (nextIdx !== currentIndex) targets.push(playlist[nextIdx]);
    if (prevIdx !== currentIndex && prevIdx !== nextIdx) targets.push(playlist[prevIdx]);
  }
  for (const item of targets) {
    if (!assetCache.has(item.path) && !inflightLoads.has(item.path)) {
      void loadImageAsset(item).catch(() => {});
    }
  }
}

/**
 * Load rich EXIF / GPS / file metadata by merging Lukit host `image.getMetadata`
 * with our Pure-Rust WASM multi-container EXIF/GPS parser (supports PNG eXIf, WebP EXIF,
 * TIFF, JPEG, PSD, HEIC/AVIF/JXL, DMS coordinates & signed negative altitudes).
 */
export async function loadImageMetadata(
  lukit: LukitClient,
  item: MediaFileItem,
  asset: LoadedImageAsset
): Promise<ExifMetadata> {
  const merged: ExifMetadata = {
    format: asset.formatLabel,
    width: asset.naturalWidth,
    height: asset.naturalHeight,
    fileSize: item.size || undefined,
    modifiedAtMs: item.modifiedAtMs || undefined,
    orientation: 1,
  };

  if (item.isClipboard) {
    return merged;
  }

  const [hostMeta, wasmMeta] = await Promise.all([
    lukit.image.getMetadata(item.path).catch(() => null),
    item.fileUrl
      ? fetchRawBytes(item.fileUrl, 262_143)
          .then((bytes) => wasmParseExif(bytes))
          .catch(() => ({} as ExifMetadata))
      : Promise.resolve({} as ExifMetadata),
  ]);

  if (hostMeta) {
    merged.format = hostMeta.format || merged.format;
    merged.fileSize = hostMeta.fileSize ?? merged.fileSize;
    merged.modifiedAtMs = hostMeta.modifiedAtMs ?? merged.modifiedAtMs;
    merged.bitDepth = hostMeta.bitDepth ?? null;
    merged.colorType = hostMeta.colorType ?? null;
    merged.orientation = hostMeta.orientation || merged.orientation;
    const hexif = hostMeta.exif ?? {};
    if (typeof hexif.make === "string") merged.make = hexif.make;
    if (typeof hexif.model === "string") merged.model = hexif.model;
    if (typeof hexif.software === "string") merged.software = hexif.software;
    if (typeof hexif.dateTime === "string") merged.dateTime = hexif.dateTime;
    if (typeof hexif.exposureTime === "string") merged.exposureTime = hexif.exposureTime;
    if (typeof hexif.fNumber === "number") merged.fNumber = `f/${hexif.fNumber}`;
    if (typeof hexif.iso === "number") merged.iso = hexif.iso;
    if (typeof hexif.focalLength === "number") merged.focalLength = `${hexif.focalLength} mm`;
  }

  // Rust WASM parser enriches Lens, ExposureBias, Metering, Flash, WB, ColorSpace,
  // PNG comments, WebP/HEIC/AVIF EXIF, and GPS DMS + negative altitudes
  return {
    ...merged,
    ...Object.fromEntries(
      Object.entries(wasmMeta).filter(([, v]) => v !== undefined && v !== null && v !== "")
    ),
    width: asset.naturalWidth,
    height: asset.naturalHeight,
  };
}
