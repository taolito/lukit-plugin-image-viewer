import type { CropRect } from "../types";
import type { ViewerState } from "./state";

export interface ImageScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function getImageScreenRect(
  stageW: number,
  stageH: number,
  state: ViewerState
): ImageScreenRect {
  const c = state.displayCanvas;
  if (!c || c.width === 0 || c.height === 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }
  const drawW = c.width * state.zoom;
  const drawH = c.height * state.zoom;
  const x = (stageW - drawW) * 0.5 + state.panX;
  const y = (stageH - drawH) * 0.5 + state.panY;
  return { x, y, w: drawW, h: drawH };
}

export function screenToImagePoint(
  screenX: number,
  screenY: number,
  stageW: number,
  stageH: number,
  state: ViewerState
): { ix: number; iy: number } | null {
  const c = state.displayCanvas;
  if (!c || c.width === 0 || c.height === 0) return null;
  const r = getImageScreenRect(stageW, stageH, state);
  const ix = (screenX - r.x) / state.zoom;
  const iy = (screenY - r.y) / state.zoom;
  return { ix, iy };
}

function drawCheckerboard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const style = getComputedStyle(document.documentElement);
  const ca = style.getPropertyValue("--checker-a").trim() || "#25272e";
  const cb = style.getPropertyValue("--checker-b").trim() || "#1d1f25";
  const tile = 10;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = cb;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = ca;
  const startX = Math.floor(x / tile) * tile;
  const startY = Math.floor(y / tile) * tile;
  for (let py = startY; py < y + h; py += tile) {
    const rowOdd = Math.floor(py / tile) & 1;
    for (let px = startX; px < x + w; px += tile) {
      if (((Math.floor(px / tile) + rowOdd) & 1) === 0) {
        ctx.fillRect(px, py, tile, tile);
      }
    }
  }
  ctx.restore();
}

function drawCropOverlay(
  ctx: CanvasRenderingContext2D,
  stageW: number,
  stageH: number,
  imgRect: ImageScreenRect,
  crop: CropRect,
  zoom: number
): void {
  const cx = imgRect.x + crop.x * zoom;
  const cy = imgRect.y + crop.y * zoom;
  const cw = crop.w * zoom;
  const ch = crop.h * zoom;

  // Dim outside region
  ctx.save();
  ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
  ctx.beginPath();
  ctx.rect(0, 0, stageW, stageH);
  ctx.rect(cx, cy, cw, ch);
  ctx.fill("evenodd");

  // Border + Rule-of-thirds grid
  ctx.strokeStyle = "#68c6f8";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx + cw / 3, cy);
  ctx.lineTo(cx + cw / 3, cy + ch);
  ctx.moveTo(cx + (cw * 2) / 3, cy);
  ctx.lineTo(cx + (cw * 2) / 3, cy + ch);
  ctx.moveTo(cx, cy + ch / 3);
  ctx.lineTo(cx + cw, cy + ch / 3);
  ctx.moveTo(cx, cy + (ch * 2) / 3);
  ctx.lineTo(cx + cw, cy + (ch * 2) / 3);
  ctx.stroke();

  // Corner & midpoint handles
  const pts = [
    [cx, cy],
    [cx + cw / 2, cy],
    [cx + cw, cy],
    [cx + cw, cy + ch / 2],
    [cx + cw, cy + ch],
    [cx + cw / 2, cy + ch],
    [cx, cy + ch],
    [cx, cy + ch / 2],
  ];
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#0b66c3";
  ctx.lineWidth = 1.5;
  for (const [hx, hy] of pts) {
    ctx.beginPath();
    ctx.rect(hx - 4.5, hy - 4.5, 9, 9);
    ctx.fill();
    ctx.stroke();
  }

  // Dimension badge
  const label = `${Math.round(crop.w)} × ${Math.round(crop.h)} px`;
  ctx.font = '600 11.5px "Segoe UI Variable", system-ui, sans-serif';
  const tw = ctx.measureText(label).width;
  const bx = Math.max(8, Math.min(stageW - tw - 22, cx + 6));
  const by = cy > 34 ? cy - 28 : cy + 8;
  ctx.fillStyle = "rgba(20, 22, 27, 0.88)";
  ctx.beginPath();
  ctx.roundRect(bx, by, tw + 14, 22, 6);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, bx + 7, by + 11);
  ctx.restore();
}

function drawPixelLoupe(
  ctx: CanvasRenderingContext2D,
  stageW: number,
  stageH: number,
  state: ViewerState
): void {
  const probe = state.pixelProbe;
  const srcCanvas = state.displayCanvas;
  if (!probe || !srcCanvas) return;

  const grid = 11;
  const cell = 11;
  const box = grid * cell;
  const pad = 16;
  const lx =
    probe.screenX + pad + box + 20 > stageW
      ? probe.screenX - pad - box
      : probe.screenX + pad;
  const ly =
    probe.screenY + pad + box + 56 > stageH
      ? probe.screenY - pad - box - 48
      : probe.screenY + pad;

  ctx.save();
  // Loupe card background
  ctx.fillStyle = "rgba(22, 24, 30, 0.94)";
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(lx - 6, ly - 6, box + 12, box + 48, 10);
  ctx.fill();
  ctx.stroke();

  // Sample 11x11 pixels crisp
  ctx.imageSmoothingEnabled = false;
  const half = Math.floor(grid / 2);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(lx, ly, box, box, 6);
  ctx.clip();
  ctx.fillStyle = "#14161a";
  ctx.fillRect(lx, ly, box, box);
  ctx.drawImage(
    srcCanvas,
    probe.imgX - half,
    probe.imgY - half,
    grid,
    grid,
    lx,
    ly,
    box,
    box
  );
  // Grid lines
  ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 0.5;
  for (let i = 1; i < grid; i++) {
    ctx.beginPath();
    ctx.moveTo(lx + i * cell, ly);
    ctx.lineTo(lx + i * cell, ly + box);
    ctx.moveTo(lx, ly + i * cell);
    ctx.lineTo(lx + box, ly + i * cell);
    ctx.stroke();
  }
  // Center pixel highlight
  ctx.strokeStyle = "#68c6f8";
  ctx.lineWidth = 2;
  ctx.strokeRect(lx + half * cell + 0.5, ly + half * cell + 0.5, cell - 1, cell - 1);
  ctx.restore();

  // Color swatch & values
  const infoY = ly + box + 8;
  ctx.fillStyle = probe.hex;
  ctx.beginPath();
  ctx.roundRect(lx, infoY + 2, 16, 16, 4);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#f2f4f8";
  ctx.font = '600 11px "Cascadia Code", Consolas, monospace';
  ctx.textBaseline = "top";
  ctx.fillText(probe.hex, lx + 22, infoY);

  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  ctx.font = '400 10px "Cascadia Code", Consolas, monospace';
  ctx.fillText(`(${probe.imgX}, ${probe.imgY})`, lx + 22, infoY + 15);
  ctx.restore();
}

export function renderViewerCanvas(
  canvas: HTMLCanvasElement,
  state: ViewerState
): void {
  const rect = canvas.getBoundingClientRect();
  const stageW = Math.max(1, Math.round(rect.width));
  const stageH = Math.max(1, Math.round(rect.height));
  const dpr = Math.max(1, window.devicePixelRatio || 1);

  const targetW = Math.round(stageW * dpr);
  const targetH = Math.round(stageH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Stage background
  const bgMode = state.settings.background;
  if (bgMode === "black") {
    ctx.fillStyle = "#08090c";
    ctx.fillRect(0, 0, stageW, stageH);
  } else if (bgMode === "dark") {
    ctx.fillStyle = "#17181c";
    ctx.fillRect(0, 0, stageW, stageH);
  } else if (bgMode === "checker") {
    drawCheckerboard(ctx, 0, 0, stageW, stageH);
  } else {
    const stageBg =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--viewer-stage-bg")
        .trim() || "#17181c";
    ctx.fillStyle = stageBg;
    ctx.fillRect(0, 0, stageW, stageH);
  }

  const display = state.displayCanvas;
  if (!display || display.width === 0 || display.height === 0) return;

  const imgRect = getImageScreenRect(stageW, stageH, state);
  const isPixelZoom = state.zoom >= 3 && !state.settings.highQualityResampling;
  ctx.imageSmoothingEnabled = !isPixelZoom && state.settings.highQualityResampling;
  ctx.imageSmoothingQuality = "high";

  // Draw subtle transparency checkerboard behind transparent images when bg isn't already checker
  if (bgMode !== "checker") {
    drawCheckerboard(ctx, imgRect.x, imgRect.y, imgRect.w, imgRect.h);
  }

  const orig = state.originalCompareCanvas ?? display;

  if (state.peekOriginal) {
    ctx.drawImage(orig, imgRect.x, imgRect.y, imgRect.w, imgRect.h);
    // Floating "原图" badge
    ctx.save();
    ctx.fillStyle = "rgba(18, 20, 26, 0.85)";
    ctx.beginPath();
    ctx.roundRect(stageW / 2 - 44, 56, 88, 26, 999);
    ctx.fill();
    ctx.fillStyle = "#68c6f8";
    ctx.font = '600 12px "Segoe UI Variable", system-ui, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("原图预览", stageW / 2, 69);
    ctx.restore();
  } else if (state.showCompareSplit && state.originalCompareCanvas) {
    const splitX = Math.round(imgRect.x + imgRect.w * state.compareSplitRatio);
    // Left half: Original
    ctx.save();
    ctx.beginPath();
    ctx.rect(imgRect.x, imgRect.y, Math.max(0, splitX - imgRect.x), imgRect.h);
    ctx.clip();
    ctx.drawImage(orig, imgRect.x, imgRect.y, imgRect.w, imgRect.h);
    ctx.restore();

    // Right half: Processed
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, imgRect.y, Math.max(0, imgRect.x + imgRect.w - splitX), imgRect.h);
    ctx.clip();
    ctx.drawImage(display, imgRect.x, imgRect.y, imgRect.w, imgRect.h);
    ctx.restore();

    // Divider line + labels
    ctx.save();
    ctx.strokeStyle = "#68c6f8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(splitX + 0.5, imgRect.y);
    ctx.lineTo(splitX + 0.5, imgRect.y + imgRect.h);
    ctx.stroke();

    ctx.fillStyle = "#68c6f8";
    ctx.beginPath();
    ctx.arc(splitX, imgRect.y + imgRect.h / 2, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#0b1220";
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("⇄", splitX, imgRect.y + imgRect.h / 2);

    ctx.font = '600 11px "Segoe UI Variable", system-ui, sans-serif';
    const badgeY = Math.max(imgRect.y + 10, 56);
    ctx.fillStyle = "rgba(18, 20, 26, 0.82)";
    ctx.beginPath();
    ctx.roundRect(splitX - 64, badgeY, 54, 22, 6);
    ctx.roundRect(splitX + 10, badgeY, 54, 22, 6);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText("原图", splitX - 37, badgeY + 11);
    ctx.fillStyle = "#68c6f8";
    ctx.fillText("调色后", splitX + 37, badgeY + 11);
    ctx.restore();
  } else {
    ctx.drawImage(display, imgRect.x, imgRect.y, imgRect.w, imgRect.h);
  }

  // Alignment horizon grid (auto-shown while straightening / perspective adjusting)
  if (state.showGridOverlay) {
    ctx.save();
    ctx.strokeStyle = "rgba(104, 198, 248, 0.35)";
    ctx.lineWidth = 1;
    const cols = 6;
    const rows = 6;
    for (let i = 1; i < cols; i++) {
      const gx = imgRect.x + (imgRect.w * i) / cols;
      ctx.beginPath();
      ctx.moveTo(gx, imgRect.y);
      ctx.lineTo(gx, imgRect.y + imgRect.h);
      ctx.stroke();
    }
    for (let j = 1; j < rows; j++) {
      const gy = imgRect.y + (imgRect.h * j) / rows;
      ctx.beginPath();
      ctx.moveTo(imgRect.x, gy);
      ctx.lineTo(imgRect.x + imgRect.w, gy);
      ctx.stroke();
    }
    ctx.restore();
  }

  // OCR bounding boxes overlay
  if (state.ocrActive && state.ocrResult && state.ocrResult.lines.length > 0) {
    const scaleX = imgRect.w / Math.max(1, state.ocrResult.width || display.width);
    const scaleY = imgRect.h / Math.max(1, state.ocrResult.height || display.height);
    ctx.save();
    ctx.strokeStyle = "rgba(104, 198, 248, 0.85)";
    ctx.fillStyle = "rgba(104, 198, 248, 0.14)";
    ctx.lineWidth = 1.5;
    for (const line of state.ocrResult.lines) {
      const rx = imgRect.x + line.bounds.x * scaleX;
      const ry = imgRect.y + line.bounds.y * scaleY;
      const rw = line.bounds.width * scaleX;
      const rh = line.bounds.height * scaleY;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
    }
    ctx.restore();
  }

  // Interactive crop overlay
  if (state.cropActive && state.cropDraft) {
    drawCropOverlay(ctx, stageW, stageH, imgRect, state.cropDraft, state.zoom);
  }

  // 11x11 Pixel Loupe
  if (state.pickerActive && state.pixelProbe) {
    drawPixelLoupe(ctx, stageW, stageH, state);
  }
}

/** Render 256-bin R / G / B / Luma histogram onto a compact canvas inside the Processing/Info HUD. */
export function renderHistogramCanvas(
  canvas: HTMLCanvasElement,
  hist: ViewerState["histogram"]
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!hist || hist.sampledPixels === 0) return;

  // Ignore extreme 0 and 255 spikes when computing vertical auto-scale
  let maxVal = 1;
  for (let i = 2; i < 254; i++) {
    const v = Math.max(hist.r[i], hist.g[i], hist.b[i], hist.luma[i]);
    if (v > maxVal) maxVal = v;
  }
  maxVal = Math.max(maxVal, 1);

  const drawChannel = (bins: Uint32Array, fill: string, stroke: string) => {
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const norm = Math.min(1, bins[i] / maxVal);
      const y = h - norm * (h - 4);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  ctx.globalCompositeOperation = "screen";
  drawChannel(hist.r, "rgba(248, 113, 113, 0.34)", "rgba(248, 113, 113, 0.78)");
  drawChannel(hist.g, "rgba(110, 231, 183, 0.30)", "rgba(110, 231, 183, 0.72)");
  drawChannel(hist.b, "rgba(104, 198, 248, 0.34)", "rgba(104, 198, 248, 0.80)");
  ctx.globalCompositeOperation = "source-over";
  drawChannel(hist.luma, "rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.62)");
}
