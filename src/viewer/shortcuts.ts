import type { LukitClient, PluginContextMenuItem } from "@taolito/lukit-plugin-sdk";
import { getSelfLabel } from "../sdk";
import type { CropRect } from "../types";
import { getImageScreenRect, screenToImagePoint } from "./canvas-renderer";
import {
  currentFile,
  rgbToHex,
  rgbToHslString,
  type ViewerState,
} from "./state";

export interface InteractionHooks {
  onRenderCanvas(): void;
  onSyncChrome(): void;
  onNavigate(delta: number): void;
  onJumpIndex(idx: number): void;
  onZoomAt(factor: number, clientX: number, clientY: number): void;
  onZoomFit(): void;
  onZoomActual(): void;
  onRotateCw(): void;
  onRotateCcw(): void;
  onFlipH(): void;
  onFlipV(): void;
  onAdjustContrast(delta: number): void;
  onAdjustSharpness(delta: number): void;
  onToggleAutoCorrect(): void;
  onToggleLdc(): void;
  onToggleLandscape(): void;
  onToggleProcessing(): void;
  onToggleInfo(): void;
  onToggleFilmstrip(): void;
  onToggleSlideshow(): void;
  onToggleCompareSplit(): void;
  onToggleCrop(): void;
  onApplyCrop(): void;
  onCancelCrop(): void;
  onTogglePicker(): void;
  onRunOcr(): void;
  onTogglePin(): void;
  onToggleBorderless(): void;
  onToggleFullscreen(): void;
  onResetEdits(): void;
  onUndo(): void;
  onRedo(): void;
  onOpenFile(): void;
  onPasteClipboard(): void;
  onCopyImage(): void;
  onCopyFilePath(): void;
  onQuickSave(): void;
  onSaveAsOpen(): void;
  onRenameOpen(): void;
  onTrashCurrent(): void;
  onRevealInExplorer(): void;
  onOpenWith(): void;
  onShowProperties(): void;
  onSetWallpaper(fit: "fill" | "fit" | "stretch" | "center" | "tile"): void;
  onChangeSort(sortBy: "name" | "mtime" | "size" | "type", sortOrder?: "asc" | "desc"): void;
  onCycleBackground(): void;
  onToggleResampling(): void;
  onOpenShortcutsModal(): void;
  onOpenSettings(): void;
  onCloseModal(): void;
  onCloseWindow(): void;
  onGifTogglePlay(): void;
  onGifStep(delta: number): void;
  onToast(msg: string): void;
  onCopyText(text: string, feedback: string): void;
}

type DragKind =
  | "none"
  | "pan"
  | "split"
  | "crop-move"
  | "crop-nw"
  | "crop-ne"
  | "crop-sw"
  | "crop-se"
  | "crop-n"
  | "crop-s"
  | "crop-w"
  | "crop-e"
  | "crop-new";

function aspectNumeric(aspect: ViewerState["cropAspect"], imgW: number, imgH: number): number | null {
  switch (aspect) {
    case "orig":
      return imgW / Math.max(1, imgH);
    case "1:1":
      return 1;
    case "4:3":
      return 4 / 3;
    case "3:2":
      return 3 / 2;
    case "16:9":
      return 16 / 9;
    default:
      return null;
  }
}

function hitTestCrop(
  screenX: number,
  screenY: number,
  stageW: number,
  stageH: number,
  state: ViewerState
): DragKind {
  const crop = state.cropDraft;
  if (!crop) return "crop-new";
  const r = getImageScreenRect(stageW, stageH, state);
  const cx = r.x + crop.x * state.zoom;
  const cy = r.y + crop.y * state.zoom;
  const cw = crop.w * state.zoom;
  const ch = crop.h * state.zoom;
  const tol = 11;

  const near = (a: number, b: number) => Math.abs(a - b) <= tol;
  if (near(screenX, cx) && near(screenY, cy)) return "crop-nw";
  if (near(screenX, cx + cw) && near(screenY, cy)) return "crop-ne";
  if (near(screenX, cx) && near(screenY, cy + ch)) return "crop-sw";
  if (near(screenX, cx + cw) && near(screenY, cy + ch)) return "crop-se";
  if (near(screenY, cy) && screenX > cx && screenX < cx + cw) return "crop-n";
  if (near(screenY, cy + ch) && screenX > cx && screenX < cx + cw) return "crop-s";
  if (near(screenX, cx) && screenY > cy && screenY < cy + ch) return "crop-w";
  if (near(screenX, cx + cw) && screenY > cy && screenY < cy + ch) return "crop-e";
  if (screenX >= cx && screenX <= cx + cw && screenY >= cy && screenY <= cy + ch) {
    return "crop-move";
  }
  return "crop-new";
}

export function bindCanvasInteractions(
  canvas: HTMLCanvasElement,
  state: ViewerState,
  hooks: InteractionHooks
): void {
  let dragKind: DragKind = "none";
  let startScreenX = 0;
  let startScreenY = 0;
  let startPanX = 0;
  let startPanY = 0;
  let startCrop: CropRect | null = null;
  let anchorImgX = 0;
  let anchorImgY = 0;

  const updatePixelProbe = (screenX: number, screenY: number) => {
    const c = state.displayCanvas;
    if (!c) return;
    const rect = canvas.getBoundingClientRect();
    const pt = screenToImagePoint(screenX, screenY, rect.width, rect.height, state);
    if (!pt) return;
    const ix = Math.floor(pt.ix);
    const iy = Math.floor(pt.iy);
    if (ix < 0 || iy < 0 || ix >= c.width || iy >= c.height) {
      state.pixelProbe = null;
      hooks.onRenderCanvas();
      return;
    }
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const px = ctx.getImageData(ix, iy, 1, 1).data;
    state.pixelProbe = {
      imgX: ix,
      imgY: iy,
      screenX,
      screenY,
      r: px[0],
      g: px[1],
      b: px[2],
      a: px[3],
      hex: rgbToHex(px[0], px[1], px[2]),
      rgb: `rgb(${px[0]}, ${px[1]}, ${px[2]})`,
      hsl: rgbToHslString(px[0], px[1], px[2]),
    };
    hooks.onRenderCanvas();
  };

  canvas.addEventListener("mousedown", (e) => {
    if (!state.displayCanvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (e.button === 1) {
      // Middle click toggles Fit ↔ 100% (classic JPEGView behavior)
      e.preventDefault();
      if (state.zoomMode === "actual") hooks.onZoomFit();
      else hooks.onZoomActual();
      return;
    }
    if (e.button !== 0) return;

    if (state.pickerActive) {
      updatePixelProbe(sx, sy);
      if (state.pixelProbe) {
        const text = e.shiftKey ? state.pixelProbe.rgb : state.pixelProbe.hex;
        hooks.onCopyText(text, `已复制色值 ${text}`);
      }
      return;
    }

    if (state.showCompareSplit && state.originalCompareCanvas) {
      const imgR = getImageScreenRect(rect.width, rect.height, state);
      const splitX = imgR.x + imgR.w * state.compareSplitRatio;
      if (Math.abs(sx - splitX) <= 16) {
        dragKind = "split";
        return;
      }
    }

    if (state.cropActive) {
      dragKind = hitTestCrop(sx, sy, rect.width, rect.height, state);
      startScreenX = sx;
      startScreenY = sy;
      startCrop = state.cropDraft ? { ...state.cropDraft } : null;
      const pt = screenToImagePoint(sx, sy, rect.width, rect.height, state);
      if (pt) {
        anchorImgX = Math.max(0, Math.min(state.displayCanvas.width, pt.ix));
        anchorImgY = Math.max(0, Math.min(state.displayCanvas.height, pt.iy));
        if (dragKind === "crop-new") {
          state.cropDraft = { x: anchorImgX, y: anchorImgY, w: 1, h: 1 };
        }
      }
      return;
    }

    dragKind = "pan";
    startScreenX = e.clientX;
    startScreenY = e.clientY;
    startPanX = state.panX;
    startPanY = state.panY;
    canvas.classList.add("is-grabbing");
  });

  window.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (state.pickerActive && dragKind === "none") {
      if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
        updatePixelProbe(sx, sy);
      }
      return;
    }

    if (dragKind === "none") return;

    if (dragKind === "pan") {
      state.panX = startPanX + (e.clientX - startScreenX);
      state.panY = startPanY + (e.clientY - startScreenY);
      hooks.onRenderCanvas();
      return;
    }

    if (dragKind === "split" && state.displayCanvas) {
      const imgR = getImageScreenRect(rect.width, rect.height, state);
      if (imgR.w > 0) {
        state.compareSplitRatio = Math.max(0.03, Math.min(0.97, (sx - imgR.x) / imgR.w));
        hooks.onRenderCanvas();
      }
      return;
    }

    if (state.cropActive && state.displayCanvas) {
      const imgW = state.displayCanvas.width;
      const imgH = state.displayCanvas.height;
      const ratio = aspectNumeric(state.cropAspect, imgW, imgH);
      const dx = (sx - startScreenX) / state.zoom;
      const dy = (sy - startScreenY) / state.zoom;

      if (dragKind === "crop-move" && startCrop) {
        const nx = Math.max(0, Math.min(imgW - startCrop.w, startCrop.x + dx));
        const ny = Math.max(0, Math.min(imgH - startCrop.h, startCrop.y + dy));
        state.cropDraft = { x: nx, y: ny, w: startCrop.w, h: startCrop.h };
      } else if (dragKind === "crop-new") {
        const pt = screenToImagePoint(sx, sy, rect.width, rect.height, state);
        if (pt) {
          const curX = Math.max(0, Math.min(imgW, pt.ix));
          const curY = Math.max(0, Math.min(imgH, pt.iy));
          let x = Math.min(anchorImgX, curX);
          let y = Math.min(anchorImgY, curY);
          let w = Math.max(8, Math.abs(curX - anchorImgX));
          let h = Math.max(8, Math.abs(curY - anchorImgY));
          if (ratio) {
            h = Math.max(8, w / ratio);
            if (y + h > imgH) {
              h = imgH - y;
              w = h * ratio;
            }
          }
          state.cropDraft = { x, y, w: Math.min(w, imgW - x), h: Math.min(h, imgH - y) };
        }
      } else if (startCrop) {
        let { x, y, w, h } = startCrop;
        if (dragKind.includes("e")) w = Math.max(16, Math.min(imgW - x, startCrop.w + dx));
        if (dragKind.includes("s")) h = Math.max(16, Math.min(imgH - y, startCrop.h + dy));
        if (dragKind.includes("w")) {
          const nx = Math.max(0, Math.min(startCrop.x + startCrop.w - 16, startCrop.x + dx));
          w = startCrop.x + startCrop.w - nx;
          x = nx;
        }
        if (dragKind.includes("n")) {
          const ny = Math.max(0, Math.min(startCrop.y + startCrop.h - 16, startCrop.y + dy));
          h = startCrop.y + startCrop.h - ny;
          y = ny;
        }
        if (ratio) {
          h = Math.max(16, Math.min(imgH - y, w / ratio));
          w = Math.min(imgW - x, h * ratio);
        }
        state.cropDraft = { x, y, w, h };
      }
      hooks.onRenderCanvas();
    }
  });

  window.addEventListener("mouseup", () => {
    if (dragKind !== "none") {
      dragKind = "none";
      canvas.classList.remove("is-grabbing");
    }
  });

  canvas.addEventListener("dblclick", (e) => {
    if (state.cropActive || state.pickerActive || !state.displayCanvas) return;
    e.preventDefault();
    if (state.zoomMode === "actual") hooks.onZoomFit();
    else hooks.onZoomActual();
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!state.displayCanvas) return;
      e.preventDefault();
      const shouldZoom =
        state.settings.wheelBehavior === "zoom" ? !e.altKey : e.ctrlKey || e.metaKey;
      if (shouldZoom) {
        const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
        hooks.onZoomAt(factor, e.clientX, e.clientY);
      } else {
        hooks.onNavigate(e.deltaY > 0 ? 1 : -1);
      }
    },
    { passive: false }
  );
}

export function bindKeyboardShortcuts(state: ViewerState, hooks: InteractionHooks): void {
  window.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName ?? "";
    const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (e.key === "Escape") {
      e.preventDefault();
      if (state.activeModal !== "none") {
        hooks.onCloseModal();
      } else if (state.cropActive) {
        hooks.onCancelCrop();
      } else if (state.pickerActive) {
        hooks.onTogglePicker();
      } else if (state.ocrActive) {
        hooks.onRunOcr();
      } else if (state.fullscreen) {
        hooks.onToggleFullscreen();
      } else {
        hooks.onCloseWindow();
      }
      return;
    }

    if (inInput) return;

    const ctrl = e.ctrlKey || e.metaKey;
    const alt = e.altKey;
    const shift = e.shiftKey;
    const key = e.key;
    const lower = key.toLowerCase();

    // Hold Space: peek original (or toggle GIF play/pause when GIF active and unmodified)
    if (key === " " && !ctrl && !alt) {
      e.preventDefault();
      if (state.asset?.gif && state.asset.gif.frames.length > 1 && !state.showProcessing) {
        hooks.onGifTogglePlay();
      } else if (!e.repeat && state.originalCompareCanvas) {
        state.peekOriginal = true;
        hooks.onRenderCanvas();
      }
      return;
    }

    if (key === "F11" && shift) {
      e.preventDefault();
      hooks.onToggleBorderless();
      return;
    }
    if (key === "F11") {
      e.preventDefault();
      hooks.onToggleFullscreen();
      return;
    }
    if (key === "F12" && shift) {
      e.preventDefault();
      hooks.onTogglePin();
      return;
    }
    if (key === "F12") {
      e.preventDefault();
      hooks.onToggleInfo();
      return;
    }
    if (key === "F5") {
      e.preventDefault();
      hooks.onToggleAutoCorrect();
      return;
    }
    if (key === "F6") {
      e.preventDefault();
      hooks.onToggleLdc();
      return;
    }
    if (key === "F2") {
      e.preventDefault();
      hooks.onRenameOpen();
      return;
    }
    if (key === "F1" || key === "?") {
      e.preventDefault();
      hooks.onOpenShortcutsModal();
      return;
    }

    // Ctrl shortcuts
    if (ctrl) {
      if (lower === "o") {
        e.preventDefault();
        hooks.onOpenFile();
      } else if (lower === "v") {
        e.preventDefault();
        hooks.onPasteClipboard();
      } else if (lower === "c" && shift) {
        e.preventDefault();
        hooks.onCopyFilePath();
      } else if (lower === "c") {
        e.preventDefault();
        hooks.onCopyImage();
      } else if (lower === "s" && shift) {
        e.preventDefault();
        hooks.onSaveAsOpen();
      } else if (lower === "s") {
        e.preventDefault();
        hooks.onQuickSave();
      } else if (lower === "z" && shift) {
        e.preventDefault();
        hooks.onRedo();
      } else if (lower === "z") {
        e.preventDefault();
        hooks.onUndo();
      } else if (lower === "y") {
        e.preventDefault();
        hooks.onRedo();
      } else if (lower === "e") {
        e.preventDefault();
        hooks.onRevealInExplorer();
      } else if (key === "=" || key === "+") {
        e.preventDefault();
        hooks.onAdjustContrast(0.08);
      } else if (key === "-") {
        e.preventDefault();
        hooks.onAdjustContrast(-0.08);
      } else if (key === "ArrowRight") {
        e.preventDefault();
        hooks.onRotateCw();
      } else if (key === "ArrowLeft") {
        e.preventDefault();
        hooks.onRotateCcw();
      }
      return;
    }

    // Alt shortcuts (JPEGView Alt +/- adjusts USM sharpness)
    if (alt) {
      if (key === "=" || key === "+") {
        e.preventDefault();
        hooks.onAdjustSharpness(0.15);
      } else if (key === "-") {
        e.preventDefault();
        hooks.onAdjustSharpness(-0.15);
      } else if (key === "Enter") {
        e.preventDefault();
        hooks.onShowProperties();
      }
      return;
    }

    // Single-key JPEGView ergonomic commands
    switch (key) {
      case "ArrowRight":
      case "PageDown":
        e.preventDefault();
        hooks.onNavigate(1);
        break;
      case "ArrowLeft":
      case "PageUp":
        e.preventDefault();
        hooks.onNavigate(-1);
        break;
      case "Home":
        e.preventDefault();
        hooks.onJumpIndex(0);
        break;
      case "End":
        e.preventDefault();
        hooks.onJumpIndex(Math.max(0, state.playlist.length - 1));
        break;
      case "+":
      case "=":
        e.preventDefault();
        hooks.onZoomAt(1.22, window.innerWidth / 2, window.innerHeight / 2);
        break;
      case "-":
        e.preventDefault();
        hooks.onZoomAt(1 / 1.22, window.innerWidth / 2, window.innerHeight / 2);
        break;
      case "0":
        e.preventDefault();
        if (state.zoomMode === "actual") hooks.onZoomFit();
        else hooks.onZoomActual();
        break;
      case "1":
        e.preventDefault();
        hooks.onZoomActual();
        break;
      case "Enter":
        e.preventDefault();
        if (state.cropActive) hooks.onApplyCrop();
        else hooks.onToggleFullscreen();
        break;
      case "Delete":
        e.preventDefault();
        hooks.onTrashCurrent();
        break;
      case "]":
        e.preventDefault();
        hooks.onRotateCw();
        break;
      case "[":
        e.preventDefault();
        hooks.onRotateCcw();
        break;
      case "\\":
        e.preventDefault();
        hooks.onToggleCompareSplit();
        break;
      case ",":
        e.preventDefault();
        hooks.onGifStep(-1);
        break;
      case ".":
        e.preventDefault();
        hooks.onGifStep(1);
        break;
      default:
        switch (lower) {
          case "f":
            e.preventDefault();
            hooks.onToggleFullscreen();
            break;
          case "t":
            e.preventDefault();
            hooks.onTogglePin();
            break;
          case "p":
            e.preventDefault();
            hooks.onToggleProcessing();
            break;
          case "i":
            e.preventDefault();
            hooks.onToggleInfo();
            break;
          case "b":
            e.preventDefault();
            hooks.onToggleFilmstrip();
            break;
          case "s":
            e.preventDefault();
            hooks.onToggleSlideshow();
            break;
          case "c":
            e.preventDefault();
            hooks.onToggleCrop();
            break;
          case "k":
            e.preventDefault();
            hooks.onTogglePicker();
            break;
          case "o":
            e.preventDefault();
            hooks.onRunOcr();
            break;
          case "h":
            e.preventDefault();
            hooks.onFlipH();
            break;
          case "v":
            e.preventDefault();
            hooks.onFlipV();
            break;
          case "l":
            e.preventDefault();
            hooks.onToggleLandscape();
            break;
          case "r":
            e.preventDefault();
            hooks.onResetEdits();
            break;
          case "g":
            e.preventDefault();
            hooks.onCycleBackground();
            break;
          case "q":
            e.preventDefault();
            hooks.onToggleResampling();
            break;
        }
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.key === " " && state.peekOriginal) {
      state.peekOriginal = false;
      hooks.onRenderCanvas();
    }
  });
}

export async function showViewerContextMenu(
  lukit: LukitClient,
  state: ViewerState,
  hooks: InteractionHooks
): Promise<void> {
  const file = currentFile(state);
  const hasFile = Boolean(file && !file.isClipboard);
  const s = state.settings;

  const items: PluginContextMenuItem[] = [
    { id: "open", label: "打开图片…  (Ctrl+O)" },
    { id: "paste", label: "粘贴剪贴板图片  (Ctrl+V)" },
    { id: "sep-1", separator: true },
    {
      id: "view-menu",
      label: "视图与窗口",
      submenu: [
        { id: "zoom-fit", label: "适应窗口  (0)", checked: state.zoomMode === "fit" },
        { id: "zoom-actual", label: "100% 原始像素  (1)", checked: state.zoomMode === "actual" },
        { id: "sep-v1", separator: true },
        { id: "borderless", label: "极简无边框  (Shift+F11)", checked: state.borderless },
        { id: "pin", label: "置顶并钉住  (Shift+F12)", checked: state.alwaysOnTop || state.pinned },
        { id: "fullscreen", label: "全屏显示  (F11)", checked: state.fullscreen },
        { id: "sep-v2", separator: true },
        { id: "bg-cycle", label: `切换背景画布 (${s.background})  (G)` },
        { id: "resampling", label: "高质量平滑重采样  (Q)", checked: s.highQualityResampling },
      ],
    },
    {
      id: "proc-menu",
      label: "JPEGView 图像增强",
      submenu: [
        { id: "proc-panel", label: "实时调色面板  (P)", checked: state.showProcessing },
        { id: "acc", label: "自动对比与色偏校正 ACC  (F5)", checked: state.edit.autoCorrect },
        {
          id: "ldc",
          label: "局部明暗校正 LDC  (F6)",
          checked: state.edit.ldcShadows > 0.01 || state.edit.ldcHighlights > 0.01,
        },
        { id: "landscape", label: "风景增强模式  (L)", checked: state.edit.landscape },
        { id: "compare", label: "原图分屏对比  (\\)", checked: state.showCompareSplit },
        { id: "sep-p1", separator: true },
        { id: "crop", label: "裁剪图像  (C)", checked: state.cropActive },
        { id: "picker", label: "取色放大镜  (K)", checked: state.pickerActive },
        { id: "ocr", label: "离线 OCR 识字  (O)", checked: state.ocrActive },
        { id: "reset", label: "重置全部调色  (R)" },
      ],
    },
    {
      id: "sort-menu",
      label: "目录排序方式",
      submenu: [
        { id: "sort-name", label: "按名称（自然序）", checked: s.sortBy === "name" },
        { id: "sort-mtime", label: "按修改时间", checked: s.sortBy === "mtime" },
        { id: "sort-size", label: "按文件大小", checked: s.sortBy === "size" },
        { id: "sort-type", label: "按文件格式", checked: s.sortBy === "type" },
        { id: "sep-s1", separator: true },
        { id: "sort-asc", label: "升序 (A → Z)", checked: s.sortOrder === "asc" },
        { id: "sort-desc", label: "降序 (Z → A)", checked: s.sortOrder === "desc" },
      ],
    },
    { id: "sep-2", separator: true },
    { id: "copy-img", label: "复制当前图像  (Ctrl+C)", enabled: Boolean(state.asset) },
    { id: "copy-path", label: "复制文件路径  (Ctrl+Shift+C)", enabled: hasFile },
    { id: "save-as", label: "导出 / 另存为…  (Ctrl+Shift+S)", enabled: Boolean(state.asset) },
    { id: "sep-3", separator: true },
    {
      id: "file-menu",
      label: "文件与系统操作",
      enabled: hasFile,
      submenu: [
        { id: "reveal", label: "在资源管理器中显示  (Ctrl+E)" },
        { id: "rename", label: "重命名…  (F2)" },
        { id: "open-with", label: "打开方式…" },
        { id: "props", label: "文件属性  (Alt+Enter)" },
        { id: "sep-f1", separator: true },
        { id: "wp-fill", label: "设为桌面壁纸（填充）" },
        { id: "wp-fit", label: "设为桌面壁纸（适应）" },
        { id: "wp-center", label: "设为桌面壁纸（居中）" },
        { id: "sep-f2", separator: true },
        { id: "trash", label: "移入回收站  (Delete)" },
      ],
    },
    { id: "shortcuts", label: "快捷键速查  (F1)" },
    { id: "settings", label: "查看器偏好与文件关联设置…" },
  ];

  const res = await lukit.window
    .showContextMenu(items, { label: getSelfLabel(lukit) })
    .catch(() => ({ selectedId: null }));

  switch (res.selectedId) {
    case "open":
      hooks.onOpenFile();
      break;
    case "paste":
      hooks.onPasteClipboard();
      break;
    case "zoom-fit":
      hooks.onZoomFit();
      break;
    case "zoom-actual":
      hooks.onZoomActual();
      break;
    case "borderless":
      hooks.onToggleBorderless();
      break;
    case "pin":
      hooks.onTogglePin();
      break;
    case "fullscreen":
      hooks.onToggleFullscreen();
      break;
    case "bg-cycle":
      hooks.onCycleBackground();
      break;
    case "resampling":
      hooks.onToggleResampling();
      break;
    case "proc-panel":
      hooks.onToggleProcessing();
      break;
    case "acc":
      hooks.onToggleAutoCorrect();
      break;
    case "ldc":
      hooks.onToggleLdc();
      break;
    case "landscape":
      hooks.onToggleLandscape();
      break;
    case "compare":
      hooks.onToggleCompareSplit();
      break;
    case "crop":
      hooks.onToggleCrop();
      break;
    case "picker":
      hooks.onTogglePicker();
      break;
    case "ocr":
      hooks.onRunOcr();
      break;
    case "reset":
      hooks.onResetEdits();
      break;
    case "sort-name":
      hooks.onChangeSort("name");
      break;
    case "sort-mtime":
      hooks.onChangeSort("mtime");
      break;
    case "sort-size":
      hooks.onChangeSort("size");
      break;
    case "sort-type":
      hooks.onChangeSort("type");
      break;
    case "sort-asc":
      hooks.onChangeSort(state.settings.sortBy, "asc");
      break;
    case "sort-desc":
      hooks.onChangeSort(state.settings.sortBy, "desc");
      break;
    case "copy-img":
      hooks.onCopyImage();
      break;
    case "copy-path":
      hooks.onCopyFilePath();
      break;
    case "save-as":
      hooks.onSaveAsOpen();
      break;
    case "reveal":
      hooks.onRevealInExplorer();
      break;
    case "rename":
      hooks.onRenameOpen();
      break;
    case "open-with":
      hooks.onOpenWith();
      break;
    case "props":
      hooks.onShowProperties();
      break;
    case "wp-fill":
      hooks.onSetWallpaper("fill");
      break;
    case "wp-fit":
      hooks.onSetWallpaper("fit");
      break;
    case "wp-center":
      hooks.onSetWallpaper("center");
      break;
    case "trash":
      hooks.onTrashCurrent();
      break;
    case "shortcuts":
      hooks.onOpenShortcutsModal();
      break;
    case "settings":
      hooks.onOpenSettings();
      break;
  }
}
