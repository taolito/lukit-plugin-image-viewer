import {
  bindThemeSync,
  extractDir,
  extractExt,
  extractName,
  getLukit,
  getSelfLabel,
  listDirectoryImages,
  loadSettings,
  pickImageFiles,
  pushRecentFile,
  saveSettings,
} from "../sdk";
import {
  createDefaultEditParams,
  isEditDefault,
  SUPPORTED_IMAGE_EXTENSIONS,
  type CanvasBackground,
  type ExportFormat,
  type MediaFileItem,
  type SortField,
  type SortOrder,
  type ViewerLaunchPayload,
} from "../types";
import { loadWasmCore } from "../wasm-bridge";
import { renderViewerCanvas } from "./canvas-renderer";
import {
  clearImageLoaderCache,
  evictCachedAsset,
  loadImageAsset,
  loadImageMetadata,
  prefetchNeighbors,
} from "./image-loader";
import {
  renderFullResExportCanvas,
  runViewerPipeline,
  saveImageViaDialog,
} from "./pipeline";
import {
  bindCanvasInteractions,
  bindKeyboardShortcuts,
  showViewerContextMenu,
  type InteractionHooks,
} from "./shortcuts";
import {
  computeFitZoom,
  createInitialViewerState,
  currentFile,
  effectiveImageSize,
  pushUndoSnapshot,
  type ViewerState,
} from "./state";
import {
  bindUiPanelDelegation,
  buildViewerShellHtml,
  renderFilmstrip,
  renderInfoHud,
  renderModal,
  renderOcrPanel,
  renderProcessingPanel,
  syncTopbarAndNav,
  updateHistogramCanvases,
  type UiPanelActions,
} from "./ui-panels";

const lukit = getLukit({ bindEscapeKey: false });
const state: ViewerState = createInitialViewerState();

let canvasEl: HTMLCanvasElement;
let loadRequestSeq = 0;
let dspRafPending = false;
let dspInFlight = false;
let dspNeedsRerun = false;
let gifTimerId: number | null = null;
let slideshowTimerId: number | null = null;
let gridHideTimerId: number | null = null;

function showToast(text: string, ms = 1800): void {
  state.toastText = text;
  const el = document.getElementById("viewer-toast");
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
  if (state.toastTimer !== null) {
    window.clearTimeout(state.toastTimer);
  }
  state.toastTimer = window.setTimeout(() => {
    el.hidden = true;
    state.toastText = null;
    state.toastTimer = null;
  }, ms);
}

function redrawCanvas(): void {
  renderViewerCanvas(canvasEl, state);
}

function syncAllChrome(): void {
  syncTopbarAndNav(state);
  renderInfoHud(state);
  renderProcessingPanel(state);
  renderOcrPanel(state);
  renderModal(state);
}

function applyFitViewport(mode: "fit" | "fill" | "actual" = state.settings.defaultZoomMode): void {
  const rect = canvasEl.getBoundingClientRect();
  const sz = effectiveImageSize(state);
  state.fitZoom = computeFitZoom(rect.width, rect.height, sz.w, sz.h, "fit");
  state.zoom = computeFitZoom(rect.width, rect.height, sz.w, sz.h, mode);
  state.zoomMode = mode;
  state.panX = 0;
  state.panY = 0;
  redrawCanvas();
  syncTopbarAndNav(state);
}

function zoomAtScreenPoint(factor: number, clientX: number, clientY: number): void {
  const rect = canvasEl.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const minZoom = 0.05 / dpr;
  const maxZoom = 32 / dpr;

  const oldZoom = state.zoom;
  const nextZoom = Math.max(minZoom, Math.min(maxZoom, oldZoom * factor));
  if (Math.abs(nextZoom - oldZoom) < 1e-6) return;

  const cx = rect.width * 0.5 + state.panX;
  const cy = rect.height * 0.5 + state.panY;
  const ratio = nextZoom / oldZoom;

  state.panX += (sx - cx) * (1 - ratio);
  state.panY += (sy - cy) * (1 - ratio);
  state.zoom = nextZoom;
  state.zoomMode = "custom";
  redrawCanvas();
  syncTopbarAndNav(state);
}

function scheduleDspPipeline(updateHist = true): void {
  if (dspRafPending) {
    dspNeedsRerun = true;
    return;
  }
  dspRafPending = true;
  requestAnimationFrame(async () => {
    dspRafPending = false;
    if (dspInFlight) {
      dspNeedsRerun = true;
      return;
    }
    dspInFlight = true;
    try {
      await runViewerPipeline(state, { updateHistogram: updateHist });
      redrawCanvas();
      syncTopbarAndNav(state);
      updateHistogramCanvases(state);
      if (state.showInfoHud) renderInfoHud(state);
    } finally {
      dspInFlight = false;
      if (dspNeedsRerun) {
        dspNeedsRerun = false;
        scheduleDspPipeline(updateHist);
      }
    }
  });
}

function stopGifLoop(): void {
  if (gifTimerId !== null) {
    window.clearTimeout(gifTimerId);
    gifTimerId = null;
  }
}

function startGifLoop(): void {
  stopGifLoop();
  const gif = state.asset?.gif;
  if (!gif || gif.frames.length <= 1 || !state.gifPlaying) return;

  const stepNext = async () => {
    const curGif = state.asset?.gif;
    if (!curGif || !state.gifPlaying) return;
    state.gifFrameIndex = (state.gifFrameIndex + 1) % curGif.frames.length;
    await runViewerPipeline(state, { updateHistogram: false });
    redrawCanvas();
    const counter = document.querySelector(".gif-counter");
    if (counter) {
      counter.textContent = `帧 ${state.gifFrameIndex + 1} / ${curGif.frames.length}`;
    }
    const baseDelay = curGif.frames[state.gifFrameIndex]?.delayMs ?? 100;
    const delay = Math.max(16, Math.round(baseDelay / Math.max(0.25, state.gifSpeed)));
    gifTimerId = window.setTimeout(stepNext, delay);
  };

  const firstDelay = Math.max(
    16,
    Math.round((gif.frames[state.gifFrameIndex]?.delayMs ?? 100) / Math.max(0.25, state.gifSpeed))
  );
  gifTimerId = window.setTimeout(stepNext, firstDelay);
}

function stopSlideshow(): void {
  if (slideshowTimerId !== null) {
    window.clearInterval(slideshowTimerId);
    slideshowTimerId = null;
  }
  state.slideshowActive = false;
}

function toggleSlideshow(): void {
  if (state.playlist.length <= 1) {
    showToast("当前目录仅有一张图片");
    return;
  }
  if (state.slideshowActive) {
    stopSlideshow();
    showToast("已停止幻灯片播放");
    syncTopbarAndNav(state);
    return;
  }
  state.slideshowActive = true;
  const intervalMs = Math.max(1000, Math.round(state.settings.slideshowIntervalSec * 1000));
  slideshowTimerId = window.setInterval(() => {
    if (!state.slideshowActive) return;
    if (!state.settings.slideshowLoop && state.currentIndex >= state.playlist.length - 1) {
      stopSlideshow();
      syncTopbarAndNav(state);
      showToast("幻灯片播放结束");
      return;
    }
    void selectImageIndex((state.currentIndex + 1) % state.playlist.length);
  }, intervalMs);
  showToast(`幻灯片已开始 (${state.settings.slideshowIntervalSec}s)`);
  syncTopbarAndNav(state);
}

async function watchCurrentDir(dir: string | null): Promise<void> {
  if (state.watchedDir === dir) return;
  if (state.watchedDir) {
    await lukit.fs.unwatchDir(state.watchedDir).catch(() => {});
    state.watchedDir = null;
  }
  if (dir && !dir.startsWith("clipboard://")) {
    await lukit.fs.watchDir(dir, [...SUPPORTED_IMAGE_EXTENSIONS]).catch(() => {});
    state.watchedDir = dir;
  }
}

async function selectImageIndex(index: number): Promise<void> {
  if (state.playlist.length === 0) {
    state.currentIndex = -1;
    state.asset = null;
    state.displayCanvas = null;
    state.originalCompareCanvas = null;
    state.metadata = {};
    state.histogram = null;
    stopGifLoop();
    redrawCanvas();
    syncAllChrome();
    renderFilmstrip(state);
    return;
  }

  const clamped = ((index % state.playlist.length) + state.playlist.length) % state.playlist.length;
  state.currentIndex = clamped;
  const item = state.playlist[clamped];
  const reqId = ++loadRequestSeq;

  stopGifLoop();
  state.loading = true;
  state.errorMessage = null;
  state.edit = createDefaultEditParams(state.settings);
  state.appliedCrop = null;
  state.undoStack = [];
  state.redoStack = [];
  state.cropActive = false;
  state.cropDraft = null;
  state.ocrActive = false;
  state.ocrResult = null;
  state.gifFrameIndex = 0;
  state.gifPlaying = true;
  state.peekOriginal = false;
  syncAllChrome();
  renderFilmstrip(state);

  try {
    const asset = await loadImageAsset(item);
    if (reqId !== loadRequestSeq) return;
    state.asset = asset;
    state.loading = false;

    await runViewerPipeline(state, {
      updateHistogram: state.showProcessing || state.showInfoHud,
    });
    if (reqId !== loadRequestSeq) return;

    applyFitViewport(state.settings.defaultZoomMode);
    syncAllChrome();
    void lukit.window
      .setTitle(`${item.name} (${asset.naturalWidth}×${asset.naturalHeight}) - 图片查看器`, getSelfLabel(lukit))
      .catch(() => {});

    if (asset.gif && asset.gif.frames.length > 1) {
      startGifLoop();
    }

    // Async metadata enrichment & neighbor prefetch
    void loadImageMetadata(lukit, item, asset).then((meta) => {
      if (reqId !== loadRequestSeq) return;
      state.metadata = meta;
      syncTopbarAndNav(state);
      if (state.showInfoHud) renderInfoHud(state);
    });
    void pushRecentFile(lukit, {
      path: item.path,
      name: item.name,
      ext: item.ext,
      dir: item.dir,
    });
    prefetchNeighbors(state.playlist, clamped, state.settings.prefetchCount);
  } catch (err) {
    if (reqId !== loadRequestSeq) return;
    state.loading = false;
    state.asset = null;
    state.displayCanvas = null;
    state.originalCompareCanvas = null;
    state.errorMessage = err instanceof Error ? err.message : String(err);
    redrawCanvas();
    syncAllChrome();
  }
}

async function openFilesList(
  incoming: Array<{
    path: string;
    name?: string;
    ext?: string;
    dir?: string;
    fileUrl?: string | null;
    thumbUrl?: string | null;
  }>
): Promise<void> {
  if (incoming.length === 0) return;

  const first = incoming[0];
  let firstFileUrl = first.fileUrl || "";
  let firstThumbUrl = first.thumbUrl || null;
  const targetDir = first.dir || extractDir(first.path);

  if (!firstFileUrl && first.path) {
    const urls = await lukit.media.getUrls(first.path, 256).catch(() => null);
    if (urls) {
      firstFileUrl = urls.fileUrl;
      firstThumbUrl = urls.thumbUrl;
    }
  }

  // If a single image was opened, load all sibling images in that directory (JPEGView folder browsing!)
  if (incoming.length === 1 && targetDir) {
    const siblings = await listDirectoryImages(
      lukit,
      targetDir,
      state.settings.sortBy,
      state.settings.sortOrder
    ).catch(() => []);

    if (siblings.length > 0) {
      state.playlist = siblings;
      const foundIdx = siblings.findIndex(
        (it) => it.path.toLowerCase() === first.path.toLowerCase()
      );
      await watchCurrentDir(targetDir);
      await selectImageIndex(foundIdx >= 0 ? foundIdx : 0);
      return;
    }
  }

  // Multi-file selection or fallback single item
  const normalized: MediaFileItem[] = [];
  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    let fUrl = i === 0 ? firstFileUrl : raw.fileUrl || "";
    let tUrl = i === 0 ? firstThumbUrl : raw.thumbUrl || null;
    if (!fUrl && raw.path) {
      const u = await lukit.media.getUrls(raw.path, 256).catch(() => null);
      if (u) {
        fUrl = u.fileUrl;
        tUrl = u.thumbUrl;
      }
    }
    normalized.push({
      path: raw.path,
      name: raw.name || extractName(raw.path),
      ext: (raw.ext || extractExt(raw.path)).toLowerCase(),
      dir: raw.dir || extractDir(raw.path),
      size: 0,
      modifiedAtMs: 0,
      fileUrl: fUrl,
      thumbUrl: tUrl,
    });
  }

  state.playlist = normalized;
  await watchCurrentDir(normalized.length === 1 ? normalized[0].dir : null);
  await selectImageIndex(0);
}

async function openClipboardImage(preloadedDataUrl?: string, name?: string): Promise<void> {
  try {
    let dataUrl = preloadedDataUrl;
    if (!dataUrl) {
      const clip = await lukit.clipboard.readImage({ encoding: "dataUrl" });
      dataUrl = clip.dataUrl;
    }
    if (!dataUrl) {
      // Fallback: check clipboard files
      const filesRes = await lukit.clipboard.readFiles().catch(() => ({ files: [] }));
      const imgFile = filesRes.files.find(
        (f) => !f.isDir && SUPPORTED_IMAGE_EXTENSIONS.includes(f.ext.toLowerCase() as never)
      );
      if (imgFile) {
        await openFilesList([{ path: imgFile.path, name: imgFile.name, ext: imgFile.ext }]);
        return;
      }
      showToast("剪贴板中没有图片");
      return;
    }

    const item: MediaFileItem = {
      path: `clipboard://${Date.now()}`,
      name: name || "剪贴板图片.png",
      ext: "png",
      dir: "",
      size: Math.round((dataUrl.length * 3) / 4),
      modifiedAtMs: Date.now(),
      fileUrl: dataUrl,
      thumbUrl: dataUrl,
      isClipboard: true,
      dataUrl,
    };
    state.playlist = [item];
    await watchCurrentDir(null);
    await selectImageIndex(0);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "读取剪贴板图片失败");
  }
}

async function reloadDirectorySort(sortBy: SortField, sortOrder: SortOrder): Promise<void> {
  state.settings = await saveSettings(lukit, { sortBy, sortOrder });
  const cur = currentFile(state);
  if (!cur || !cur.dir || cur.isClipboard) return;
  const siblings = await listDirectoryImages(lukit, cur.dir, sortBy, sortOrder).catch(() => []);
  if (siblings.length > 0) {
    state.playlist = siblings;
    const idx = siblings.findIndex((i) => i.path.toLowerCase() === cur.path.toLowerCase());
    state.currentIndex = idx >= 0 ? idx : 0;
    syncTopbarAndNav(state);
    renderFilmstrip(state);
    showToast(`已切换排序：${sortBy} (${sortOrder})`);
  }
}

async function copyProcessedImageToClipboard(): Promise<void> {
  if (!state.asset) return;
  try {
    const canvas = await renderFullResExportCanvas(
      state.asset,
      state.edit,
      state.appliedCrop,
      state.gifFrameIndex
    );
    const dataUrl = canvas.toDataURL("image/png");
    await lukit.clipboard.writeImage({ dataUrl });
    showToast("已复制图像到剪贴板");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "复制图像失败");
  }
}

async function quickSaveCurrent(): Promise<void> {
  const file = currentFile(state);
  if (!state.asset) return;
  if (!file || file.isClipboard || !isEditDefault(state.edit)) {
    state.activeModal = "saveAs";
    renderModal(state);
    return;
  }
  showToast("当前图像未修改");
}

async function executeTrashCurrent(): Promise<void> {
  const file = currentFile(state);
  if (!file || file.isClipboard) {
    showToast("剪贴板临时图片无法删除");
    return;
  }
  try {
    await lukit.fs.trashFile(file.path);
    evictCachedAsset(file.path);
    const removedIdx = state.currentIndex;
    state.playlist.splice(removedIdx, 1);
    showToast(`已移入回收站：${file.name}`);
    if (state.playlist.length === 0) {
      await selectImageIndex(-1);
    } else {
      await selectImageIndex(Math.min(removedIdx, state.playlist.length - 1));
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : "移入回收站失败");
  }
}

async function executeRename(newName: string): Promise<void> {
  const file = currentFile(state);
  if (!file || file.isClipboard) return;
  try {
    const res = await lukit.fs.renameFile(file.path, newName);
    evictCachedAsset(file.path);
    const urls = await lukit.media.getUrls(res.path, 256).catch(() => null);
    file.path = res.path;
    file.name = res.name || newName;
    file.ext = extractExt(file.path);
    if (urls) {
      file.fileUrl = urls.fileUrl;
      file.thumbUrl = urls.thumbUrl;
    }
    state.activeModal = "none";
    syncAllChrome();
    renderFilmstrip(state);
    showToast(`已重命名为 ${file.name}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "重命名失败");
  }
}

async function runOcrCurrent(): Promise<void> {
  if (!state.asset) return;
  if (state.ocrActive && !state.ocrLoading) {
    state.ocrActive = false;
    state.ocrResult = null;
    redrawCanvas();
    syncAllChrome();
    return;
  }
  state.ocrActive = true;
  state.ocrLoading = true;
  state.ocrResult = null;
  renderOcrPanel(state);
  syncTopbarAndNav(state);

  try {
    const file = currentFile(state);
    const unmodifiedFile =
      file && !file.isClipboard && isEditDefault(state.edit) && !state.appliedCrop && !state.asset.decodedByRust;
    const res = unmodifiedFile
      ? await lukit.ocr.recognize({ filePath: file.path })
      : await lukit.ocr.recognize({
          dataUrl: (
            await renderFullResExportCanvas(
              state.asset,
              state.edit,
              state.appliedCrop,
              state.gifFrameIndex
            )
          ).toDataURL("image/png"),
        });
    state.ocrLoading = false;
    state.ocrResult = res;
    redrawCanvas();
    renderOcrPanel(state);
  } catch (err) {
    state.ocrLoading = false;
    state.ocrActive = false;
    renderOcrPanel(state);
    syncTopbarAndNav(state);
    showToast(err instanceof Error ? err.message : "OCR 识别失败");
  }
}

async function applyWindowPinState(pinned: boolean, alwaysOnTop: boolean): Promise<void> {
  const label = getSelfLabel(lukit);
  state.pinned = pinned;
  state.alwaysOnTop = alwaysOnTop;
  await Promise.all([
    lukit.window.setPinned(pinned, label).catch(() => {}),
    lukit.window.setAlwaysOnTop(alwaysOnTop, label).catch(() => {}),
  ]);
  syncTopbarAndNav(state);
}

let sliderUndoArmed = true;

function handleEditSlider(key: string, value: number, dragging: boolean): void {
  if (sliderUndoArmed) {
    pushUndoSnapshot(state);
    sliderUndoArmed = false;
  }
  if (!dragging) {
    sliderUndoArmed = true;
  }

  switch (key) {
    case "brightness":
      state.edit.brightness = value;
      break;
    case "contrast":
      state.edit.contrast = value;
      break;
    case "gamma":
      state.edit.gamma = value;
      break;
    case "saturation":
      state.edit.saturation = value;
      break;
    case "cyanRed":
      state.edit.cyanRed = value;
      break;
    case "magentaGreen":
      state.edit.magentaGreen = value;
      break;
    case "yellowBlue":
      state.edit.yellowBlue = value;
      break;
    case "ldcShadows":
      state.edit.ldcShadows = value;
      break;
    case "ldcHighlights":
      state.edit.ldcHighlights = value;
      break;
    case "sharpness":
      state.edit.sharpness = value;
      break;
    case "freeAngle":
      state.edit.freeAngle = value;
      break;
    case "perspH":
      state.edit.perspH = value;
      break;
    case "perspV":
      state.edit.perspV = value;
      break;
  }

  // Auto-show alignment grid while adjusting straighten angle / perspective
  if (key === "freeAngle" || key === "perspH" || key === "perspV") {
    state.showGridOverlay = true;
    if (gridHideTimerId !== null) window.clearTimeout(gridHideTimerId);
    if (!dragging) {
      gridHideTimerId = window.setTimeout(() => {
        state.showGridOverlay = false;
        redrawCanvas();
      }, 650);
    }
  }

  scheduleDspPipeline(!dragging);
}

const hooks: InteractionHooks = {
  onRenderCanvas: redrawCanvas,
  onSyncChrome: syncAllChrome,
  onNavigate(delta) {
    if (state.playlist.length <= 1) return;
    void selectImageIndex(state.currentIndex + delta);
  },
  onJumpIndex(idx) {
    if (state.playlist.length === 0) return;
    void selectImageIndex(idx);
  },
  onZoomAt: zoomAtScreenPoint,
  onZoomFit() {
    applyFitViewport("fit");
  },
  onZoomActual() {
    applyFitViewport("actual");
  },
  onRotateCw() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.rotateSteps = (state.edit.rotateSteps + 1) % 4;
    void runViewerPipeline(state, { updateHistogram: false }).then(() => {
      applyFitViewport(state.zoomMode === "actual" ? "actual" : "fit");
      showToast("顺时针旋转 90°");
    });
  },
  onRotateCcw() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.rotateSteps = (state.edit.rotateSteps + 3) % 4;
    void runViewerPipeline(state, { updateHistogram: false }).then(() => {
      applyFitViewport(state.zoomMode === "actual" ? "actual" : "fit");
      showToast("逆时针旋转 90°");
    });
  },
  onFlipH() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.flipH = !state.edit.flipH;
    scheduleDspPipeline(false);
    showToast("已水平翻转");
  },
  onFlipV() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.flipV = !state.edit.flipV;
    scheduleDspPipeline(false);
    showToast("已垂直翻转");
  },
  onAdjustContrast(delta) {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.contrast = Math.max(-1, Math.min(1, state.edit.contrast + delta));
    scheduleDspPipeline(true);
    if (state.showProcessing) renderProcessingPanel(state);
    showToast(`对比度 ${Math.round(state.edit.contrast * 100)}%`);
  },
  onAdjustSharpness(delta) {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.sharpness = Math.max(0, Math.min(2, state.edit.sharpness + delta));
    scheduleDspPipeline(true);
    if (state.showProcessing) renderProcessingPanel(state);
    showToast(`USM 锐化 ${Math.round(state.edit.sharpness * 100)}%`);
  },
  onToggleAutoCorrect() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.autoCorrect = !state.edit.autoCorrect;
    scheduleDspPipeline(true);
    if (state.showProcessing) renderProcessingPanel(state);
    showToast(state.edit.autoCorrect ? "已开启 ACC 自动校色 (F5)" : "已关闭 ACC 自动校色");
  },
  onToggleLdc() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    const active = state.edit.ldcShadows > 0.01 || state.edit.ldcHighlights > 0.01;
    if (active) {
      state.edit.ldcShadows = 0;
      state.edit.ldcHighlights = 0;
      showToast("已关闭 LDC 局部明暗校正");
    } else {
      state.edit.ldcShadows = 0.45;
      state.edit.ldcHighlights = 0.35;
      showToast("已开启 LDC 局部明暗校正 (F6)");
    }
    scheduleDspPipeline(true);
    if (state.showProcessing) renderProcessingPanel(state);
  },
  onToggleLandscape() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit.landscape = !state.edit.landscape;
    scheduleDspPipeline(true);
    if (state.showProcessing) renderProcessingPanel(state);
    showToast(state.edit.landscape ? "已开启风景增强模式 (L)" : "已关闭风景增强模式");
  },
  onToggleProcessing() {
    state.showProcessing = !state.showProcessing;
    if (state.showProcessing) state.ocrActive = false;
    if (state.showProcessing && state.asset && !state.histogram) {
      scheduleDspPipeline(true);
    }
    syncAllChrome();
  },
  onToggleInfo() {
    state.showInfoHud = !state.showInfoHud;
    if (state.showInfoHud && state.asset && !state.histogram) {
      scheduleDspPipeline(true);
    }
    syncAllChrome();
  },
  onToggleFilmstrip() {
    state.showFilmstrip = !state.showFilmstrip;
    syncTopbarAndNav(state);
    renderFilmstrip(state);
  },
  onToggleSlideshow: toggleSlideshow,
  onToggleCompareSplit() {
    if (!state.asset) return;
    state.showCompareSplit = !state.showCompareSplit;
    redrawCanvas();
    syncAllChrome();
  },
  onToggleCrop() {
    if (!state.asset || !state.displayCanvas) return;
    if (state.cropActive) {
      state.cropActive = false;
      state.cropDraft = null;
    } else {
      state.cropActive = true;
      state.pickerActive = false;
      const w = state.displayCanvas.width;
      const h = state.displayCanvas.height;
      const m = Math.round(Math.min(w, h) * 0.1);
      state.cropDraft = { x: m, y: m, w: Math.max(16, w - m * 2), h: Math.max(16, h - m * 2) };
    }
    redrawCanvas();
    syncTopbarAndNav(state);
  },
  onApplyCrop() {
    if (!state.cropActive || !state.cropDraft || !state.asset || !state.displayCanvas) return;
    pushUndoSnapshot(state);
    const baseCrop = state.appliedCrop;
    const prevW = state.displayCanvas.width;
    const prevH = state.displayCanvas.height;
    const fullOrientedW =
      state.edit.rotateSteps % 2 === 1 ? state.asset.previewData.height : state.asset.previewData.width;
    const fullOrientedH =
      state.edit.rotateSteps % 2 === 1 ? state.asset.previewData.width : state.asset.previewData.height;

    const originX = baseCrop ? baseCrop.x : 0;
    const originY = baseCrop ? baseCrop.y : 0;
    const scaleX = (baseCrop ? baseCrop.w : fullOrientedW) / Math.max(1, prevW);
    const scaleY = (baseCrop ? baseCrop.h : fullOrientedH) / Math.max(1, prevH);

    state.appliedCrop = {
      x: Math.round(originX + state.cropDraft.x * scaleX),
      y: Math.round(originY + state.cropDraft.y * scaleY),
      w: Math.max(8, Math.round(state.cropDraft.w * scaleX)),
      h: Math.max(8, Math.round(state.cropDraft.h * scaleY)),
    };
    state.cropActive = false;
    state.cropDraft = null;
    void runViewerPipeline(state, { updateHistogram: true }).then(() => {
      applyFitViewport("fit");
      syncAllChrome();
      showToast("已应用裁剪 (Ctrl+Z 可撤销)");
    });
  },
  onCancelCrop() {
    state.cropActive = false;
    state.cropDraft = null;
    redrawCanvas();
    syncTopbarAndNav(state);
  },
  onTogglePicker() {
    if (!state.asset) return;
    state.pickerActive = !state.pickerActive;
    if (state.pickerActive) {
      state.cropActive = false;
      showToast("取色放大镜已开启：左键复制 HEX，Shift+左键复制 RGB");
    } else {
      state.pixelProbe = null;
    }
    redrawCanvas();
    syncTopbarAndNav(state);
  },
  onRunOcr() {
    void runOcrCurrent();
  },
  onTogglePin() {
    const next = !(state.alwaysOnTop || state.pinned);
    void applyWindowPinState(next, next).then(() => {
      showToast(next ? "已置顶并钉住窗口" : "已取消置顶");
    });
  },
  onToggleBorderless() {
    state.borderless = !state.borderless;
    syncTopbarAndNav(state);
    showToast(state.borderless ? "极简无边框模式 (悬停顶部/底部唤出栏)" : "已恢复标准顶栏");
  },
  onToggleFullscreen() {
    const label = getSelfLabel(lukit);
    const next = !state.fullscreen;
    void lukit.window
      .setFullscreen(next, label)
      .then(() => {
        state.fullscreen = next;
        syncTopbarAndNav(state);
        window.setTimeout(() => applyFitViewport(state.zoomMode === "actual" ? "actual" : "fit"), 80);
      })
      .catch(() => {});
  },
  onResetEdits() {
    if (!state.asset) return;
    pushUndoSnapshot(state);
    state.edit = createDefaultEditParams();
    state.appliedCrop = null;
    void runViewerPipeline(state, { updateHistogram: true }).then(() => {
      applyFitViewport("fit");
      syncAllChrome();
      showToast("已重置全部调色与几何变更");
    });
  },
  onUndo() {
    const snap = state.undoStack.pop();
    if (!snap) return;
    state.redoStack.push({
      params: { ...state.edit },
      crop: state.appliedCrop ? { ...state.appliedCrop } : null,
    });
    state.edit = { ...snap.params };
    state.appliedCrop = snap.crop ? { ...snap.crop } : null;
    scheduleDspPipeline(true);
    syncAllChrome();
    showToast("已撤销");
  },
  onRedo() {
    const snap = state.redoStack.pop();
    if (!snap) return;
    state.undoStack.push({
      params: { ...state.edit },
      crop: state.appliedCrop ? { ...state.appliedCrop } : null,
    });
    state.edit = { ...snap.params };
    state.appliedCrop = snap.crop ? { ...snap.crop } : null;
    scheduleDspPipeline(true);
    syncAllChrome();
    showToast("已重做");
  },
  onOpenFile() {
    void pickImageFiles(lukit, true).then((files) => {
      if (files.length > 0) void openFilesList(files);
    });
  },
  onPasteClipboard() {
    void openClipboardImage();
  },
  onCopyImage() {
    void copyProcessedImageToClipboard();
  },
  onCopyFilePath() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    void lukit.clipboard.write(file.path).then(() => showToast("已复制文件路径"));
  },
  onQuickSave() {
    void quickSaveCurrent();
  },
  onSaveAsOpen() {
    if (!state.asset) return;
    state.activeModal = "saveAs";
    renderModal(state);
  },
  onRenameOpen() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    state.activeModal = "rename";
    renderModal(state);
  },
  onTrashCurrent() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    if (state.settings.confirmBeforeTrash) {
      state.activeModal = "trashConfirm";
      renderModal(state);
    } else {
      void executeTrashCurrent();
    }
  },
  onRevealInExplorer() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    void lukit.shell.revealInExplorer(file.path).catch(() => {});
  },
  onOpenWith() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    void lukit.shell.openWith(file.path).catch(() => {});
  },
  onShowProperties() {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    void lukit.shell.showFileProperties(file.path).catch(() => {});
  },
  onSetWallpaper(fit) {
    const file = currentFile(state);
    if (!file || file.isClipboard) return;
    void lukit.system
      .setWallpaper(file.path, fit)
      .then(() => showToast("已设为桌面壁纸"))
      .catch((err) => showToast(err instanceof Error ? err.message : "设置壁纸失败"));
  },
  onChangeSort(sortBy, sortOrder) {
    void reloadDirectorySort(sortBy, sortOrder ?? state.settings.sortOrder);
  },
  onCycleBackground() {
    const order: CanvasBackground[] = ["auto", "dark", "black", "checker"];
    const next = order[(order.indexOf(state.settings.background) + 1) % order.length];
    state.settings.background = next;
    void saveSettings(lukit, { background: next });
    redrawCanvas();
    const names: Record<CanvasBackground, string> = {
      auto: "跟随主题",
      dark: "深炭灰",
      black: "纯黑",
      checker: "透明棋盘格",
    };
    showToast(`画布背景：${names[next]}`);
  },
  onToggleResampling() {
    state.settings.highQualityResampling = !state.settings.highQualityResampling;
    void saveSettings(lukit, { highQualityResampling: state.settings.highQualityResampling });
    redrawCanvas();
    showToast(state.settings.highQualityResampling ? "平滑高质量重采样" : "邻近像素锐利模式（像素画）");
  },
  onOpenShortcutsModal() {
    state.activeModal = state.activeModal === "shortcuts" ? "none" : "shortcuts";
    renderModal(state);
  },
  onOpenSettings() {
    void lukit.window.openMain({ featureCode: "settings", route: "/settings" }).catch(() => {});
  },
  onCloseModal() {
    state.activeModal = "none";
    renderModal(state);
  },
  onCloseWindow() {
    stopSlideshow();
    stopGifLoop();
    void watchCurrentDir(null);
    const label = getSelfLabel(lukit);
    void lukit.window.hide(label ? { label, target: "plugin" } : { target: "plugin" }).catch(() => {
      lukit.escape();
    });
  },
  onGifTogglePlay() {
    if (!state.asset?.gif) return;
    state.gifPlaying = !state.gifPlaying;
    if (state.gifPlaying) startGifLoop();
    else stopGifLoop();
    syncTopbarAndNav(state);
  },
  onGifStep(delta) {
    const gif = state.asset?.gif;
    if (!gif || gif.frames.length <= 1) return;
    state.gifPlaying = false;
    stopGifLoop();
    state.gifFrameIndex = (state.gifFrameIndex + delta + gif.frames.length) % gif.frames.length;
    scheduleDspPipeline(false);
    syncTopbarAndNav(state);
  },
  onToast: showToast,
  onCopyText(text, feedback) {
    void lukit.clipboard.write(text).then(() => showToast(feedback));
  },
};

const uiActions: UiPanelActions = {
  onOpenFile: hooks.onOpenFile,
  onPasteClipboard: hooks.onPasteClipboard,
  onPrev: () => hooks.onNavigate(-1),
  onNext: () => hooks.onNavigate(1),
  onSelectIndex: (idx) => void selectImageIndex(idx),
  onZoomIn: () => hooks.onZoomAt(1.25, window.innerWidth / 2, window.innerHeight / 2),
  onZoomOut: () => hooks.onZoomAt(1 / 1.25, window.innerWidth / 2, window.innerHeight / 2),
  onZoomFit: hooks.onZoomFit,
  onZoomActual: hooks.onZoomActual,
  onRotateCw: hooks.onRotateCw,
  onRotateCcw: hooks.onRotateCcw,
  onFlipH: hooks.onFlipH,
  onFlipV: hooks.onFlipV,
  onToggleProcessing: hooks.onToggleProcessing,
  onToggleInfo: hooks.onToggleInfo,
  onToggleFilmstrip: hooks.onToggleFilmstrip,
  onToggleSlideshow: hooks.onToggleSlideshow,
  onToggleCompareSplit: hooks.onToggleCompareSplit,
  onToggleCrop: hooks.onToggleCrop,
  onApplyCrop: hooks.onApplyCrop,
  onCancelCrop: hooks.onCancelCrop,
  onSetCropAspect(aspect) {
    state.cropAspect = aspect;
    syncTopbarAndNav(state);
    redrawCanvas();
  },
  onTogglePicker: hooks.onTogglePicker,
  onRunOcr: hooks.onRunOcr,
  onCloseOcr() {
    state.ocrActive = false;
    state.ocrResult = null;
    redrawCanvas();
    syncAllChrome();
  },
  onCopyOcrText() {
    const t = state.ocrResult?.text?.trim();
    if (t) hooks.onCopyText(t, "已复制全部识别文字");
  },
  onTogglePin: hooks.onTogglePin,
  onToggleBorderless: hooks.onToggleBorderless,
  onToggleFullscreen: hooks.onToggleFullscreen,
  onMinimize() {
    void lukit.window.minimize(getSelfLabel(lukit)).catch(() => {});
  },
  onToggleMaximize() {
    const label = getSelfLabel(lukit);
    void lukit.window
      .isMaximized(label)
      .then((res) =>
        res.maximized ? lukit.window.unmaximize(label) : lukit.window.maximize(label)
      )
      .catch(() => {});
  },
  onCloseWindow: hooks.onCloseWindow,
  onOpenContextMenu: () => void showViewerContextMenu(lukit, state, hooks),
  onStartWindowDrag() {
    void lukit.window.startDragging(getSelfLabel(lukit)).catch(() => {});
  },
  onToggleAutoCorrect: hooks.onToggleAutoCorrect,
  onToggleLdc: hooks.onToggleLdc,
  onToggleLandscape: hooks.onToggleLandscape,
  onResetEdits: hooks.onResetEdits,
  onUndo: hooks.onUndo,
  onRedo: hooks.onRedo,
  onEditSlider: handleEditSlider,
  onEditBool(key, value) {
    if (key === "autoCropRotated") {
      state.edit.autoCropRotated = value;
      scheduleDspPipeline(false);
    }
  },
  onSetChannelMode(mode) {
    pushUndoSnapshot(state);
    state.edit.channelMode = mode;
    scheduleDspPipeline(true);
    renderProcessingPanel(state);
  },
  onSaveAsOpen: hooks.onSaveAsOpen,
  onQuickSave: hooks.onQuickSave,
  onCopyImage: hooks.onCopyImage,
  onTrashCurrent: hooks.onTrashCurrent,
  onGifTogglePlay: hooks.onGifTogglePlay,
  onGifStep: hooks.onGifStep,
  onGifSpeed(speed) {
    state.gifSpeed = speed;
    if (state.gifPlaying) startGifLoop();
    syncTopbarAndNav(state);
  },
  onCopyText: hooks.onCopyText,
  onCloseModal: hooks.onCloseModal,
  onConfirmRename(newName) {
    void executeRename(newName);
  },
  onConfirmSaveAs(format: ExportFormat, quality: number) {
    state.activeModal = "none";
    renderModal(state);
    showToast("正在全分辨率编码保存…");
    void saveImageViaDialog(lukit, state, format, quality)
      .then((res) => {
        if (res.saved) showToast(`已保存：${extractName(res.path || "")}`);
      })
      .catch((err) => showToast(err instanceof Error ? err.message : "保存失败"));
  },
  onConfirmTrash() {
    state.activeModal = "none";
    renderModal(state);
    void executeTrashCurrent();
  },
  onOpenSettings: hooks.onOpenSettings,
};

function handleIncomingParams(params: unknown): void {
  if (!params || typeof params !== "object") return;
  const p = params as ViewerLaunchPayload;
  if (Array.isArray(p.files) && p.files.length > 0) {
    void openFilesList(p.files);
  } else if (typeof p.clipboardDataUrl === "string" && p.clipboardDataUrl) {
    void openClipboardImage(p.clipboardDataUrl, p.clipboardName);
  } else if (p.openDialog) {
    hooks.onOpenFile();
  }
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("viewer-root");
  if (!root) return;

  root.innerHTML = buildViewerShellHtml();
  canvasEl = document.getElementById("viewer-canvas") as HTMLCanvasElement;

  bindThemeSync(lukit);
  lukit.onThemeChange(() => {
    window.requestAnimationFrame(() => redrawCanvas());
  });
  bindUiPanelDelegation(root, state, uiActions);
  bindCanvasInteractions(canvasEl, state, hooks);
  bindKeyboardShortcuts(state, hooks);

  // Native right-click context menu on canvas
  canvasEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void showViewerContextMenu(lukit, state, hooks);
  });

  // Register ALL host lifecycle / open-files / drag-drop listeners SYNCHRONOUSLY
  // before any async IPC so cold-start events are never missed!
  lukit.onEnter((ev) => {
    if (ev.params) handleIncomingParams(ev.params);
  });

  lukit.onOpenFiles((ev) => {
    if (ev.files && ev.files.length > 0) {
      void openFilesList(ev.files);
    }
  });

  lukit.onFileDrop((ev) => {
    if (!ev.files || ev.files.length === 0) return;
    const valid = ev.files.filter((f) => Boolean(f.path));
    if (valid.length > 0) {
      void openFilesList(valid);
    }
  });

  lukit.onFsDirChanged((ev) => {
    if (!state.watchedDir || ev.dir.toLowerCase() !== state.watchedDir.toLowerCase()) return;
    const cur = currentFile(state);
    void listDirectoryImages(
      lukit,
      state.watchedDir,
      state.settings.sortBy,
      state.settings.sortOrder
    ).then((items) => {
      clearImageLoaderCache();
      state.playlist = items;
      if (items.length === 0) {
        void selectImageIndex(-1);
        return;
      }
      const nextIdx = cur
        ? items.findIndex((it) => it.path.toLowerCase() === cur.path.toLowerCase())
        : 0;
      if (nextIdx >= 0) {
        state.currentIndex = nextIdx;
        syncTopbarAndNav(state);
        renderFilmstrip(state);
      } else {
        void selectImageIndex(Math.min(state.currentIndex, items.length - 1));
      }
    });
  });

  lukit.onLifecycle((ev) => {
    if (ev.state === "hidden") {
      stopSlideshow();
      stopGifLoop();
    } else if (ev.state === "shown" && state.asset?.gif && state.gifPlaying) {
      startGifLoop();
    }
  });

  const ro = new ResizeObserver(() => {
    if (state.asset && state.zoomMode !== "custom") {
      applyFitViewport(state.zoomMode);
    } else {
      redrawCanvas();
    }
  });
  ro.observe(canvasEl);

  syncAllChrome();
  redrawCanvas();

  // Pre-warm Rust WASM core & load persisted settings in parallel
  const [settings] = await Promise.all([
    loadSettings(lukit),
    loadWasmCore().catch(() => null),
  ]);

  state.settings = settings;
  state.borderless = settings.borderlessOnStartup;
  state.alwaysOnTop = settings.alwaysOnTopOnStartup;
  state.pinned = settings.autoPinWindow || settings.alwaysOnTopOnStartup;
  state.showFilmstrip = settings.showFilmstripByDefault;
  state.showInfoHud = settings.showInfoHudByDefault;
  if (!state.asset) {
    state.edit = createDefaultEditParams(settings);
  }

  if (state.pinned || state.alwaysOnTop) {
    void applyWindowPinState(state.pinned, state.alwaysOnTop);
  }

  const ctx = lukit.getWindowContext();
  if (ctx.params && !state.asset && !state.loading) {
    handleIncomingParams(ctx.params);
  } else {
    syncAllChrome();
    redrawCanvas();
  }
}

void bootstrap();
