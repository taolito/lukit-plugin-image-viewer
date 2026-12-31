import { ICONS } from "../icons";
import { escHtml, formatBytes } from "../sdk";
import { isEditDefault, type ExportFormat } from "../types";
import { renderHistogramCanvas } from "./canvas-renderer";
import { currentFile, effectiveImageSize, type ViewerState } from "./state";

export interface UiPanelActions {
  onOpenFile(): void;
  onPasteClipboard(): void;
  onPrev(): void;
  onNext(): void;
  onSelectIndex(idx: number): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomFit(): void;
  onZoomActual(): void;
  onRotateCw(): void;
  onRotateCcw(): void;
  onFlipH(): void;
  onFlipV(): void;
  onToggleProcessing(): void;
  onToggleInfo(): void;
  onToggleFilmstrip(): void;
  onToggleSlideshow(): void;
  onToggleCompareSplit(): void;
  onToggleCrop(): void;
  onApplyCrop(): void;
  onCancelCrop(): void;
  onSetCropAspect(aspect: ViewerState["cropAspect"]): void;
  onTogglePicker(): void;
  onRunOcr(): void;
  onCloseOcr(): void;
  onCopyOcrText(): void;
  onTogglePin(): void;
  onToggleBorderless(): void;
  onToggleFullscreen(): void;
  onMinimize(): void;
  onToggleMaximize(): void;
  onCloseWindow(): void;
  onOpenContextMenu(): void;
  onStartWindowDrag(): void;
  onToggleAutoCorrect(): void;
  onToggleLdc(): void;
  onToggleLandscape(): void;
  onResetEdits(): void;
  onUndo(): void;
  onRedo(): void;
  onEditSlider(key: string, value: number, dragging: boolean): void;
  onEditBool(key: string, value: boolean): void;
  onSetChannelMode(mode: 0 | 1 | 2 | 3 | 4 | 5): void;
  onSaveAsOpen(): void;
  onQuickSave(): void;
  onCopyImage(): void;
  onTrashCurrent(): void;
  onGifTogglePlay(): void;
  onGifStep(delta: number): void;
  onGifSpeed(speed: number): void;
  onCopyText(text: string, feedback: string): void;
  onCloseModal(): void;
  onConfirmRename(newName: string): void;
  onConfirmSaveAs(format: ExportFormat, quality: number): void;
  onConfirmTrash(): void;
  onOpenSettings(): void;
}

function fmtSliderVal(key: string, v: number): string {
  if (key === "gamma") return v.toFixed(2);
  if (key === "freeAngle") return `${v >= 0 ? "+" : ""}${v.toFixed(1)}°`;
  if (key === "perspH" || key === "perspV") return `${Math.round(v * 100)}%`;
  if (key === "sharpenRadius") return `${v.toFixed(1)}px`;
  if (key === "ldcShadows" || key === "ldcHighlights" || key === "sharpness") {
    return `${Math.round(v * 100)}%`;
  }
  const pct = Math.round(v * 100);
  return pct > 0 ? `+${pct}` : `${pct}`;
}

function sliderRow(
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  val: number,
  defVal: number
): string {
  const modified = Math.abs(val - defVal) > step * 0.4;
  return `
    <div class="proc-row">
      <div class="proc-row-head">
        <span class="proc-label ${modified ? "is-mod" : ""}">${escHtml(label)}</span>
        <span class="proc-val" data-val-for="${key}">${fmtSliderVal(key, val)}</span>
      </div>
      <input
        type="range"
        class="proc-slider"
        data-slider="${key}"
        data-default="${defVal}"
        min="${min}"
        max="${max}"
        step="${step}"
        value="${val}"
        title="双击重置为默认值"
      />
    </div>
  `;
}

export function buildViewerShellHtml(): string {
  return `
    <div class="viewer-shell" id="viewer-shell">
      <canvas class="viewer-canvas" id="viewer-canvas"></canvas>

      <!-- Top Hover Chrome / Title Bar -->
      <header class="viewer-topbar" id="viewer-topbar">
        <div class="topbar-drag" id="topbar-drag">
          <span class="topbar-index" id="topbar-index"></span>
          <span class="topbar-title" id="topbar-title">图片查看器</span>
          <span class="topbar-badges" id="topbar-badges"></span>
        </div>
        <div class="topbar-actions">
          <button type="button" class="v-icon-btn" data-act="open" title="打开图片 (Ctrl+O)">${ICONS.folderOpen}</button>
          <button type="button" class="v-icon-btn" data-act="pin" id="btn-pin" title="置顶并钉住窗口 (Shift+F12 / T)">${ICONS.pin}</button>
          <button type="button" class="v-icon-btn" data-act="borderless" id="btn-borderless" title="极简无边框模式 (Shift+F11)">${ICONS.borderless}</button>
          <button type="button" class="v-icon-btn" data-act="fullscreen" id="btn-fullscreen" title="全屏 (Enter / F11)">${ICONS.fullscreen}</button>
          <span class="v-sep"></span>
          <button type="button" class="v-icon-btn" data-act="minimize" title="最小化">${ICONS.minimize}</button>
          <button type="button" class="v-icon-btn" data-act="maximize" title="最大化 / 还原">${ICONS.maximize}</button>
          <button type="button" class="v-icon-btn v-icon-close" data-act="close" title="关闭 (Esc)">${ICONS.close}</button>
        </div>
      </header>

      <!-- Side Previous / Next Hover Chevrons -->
      <button type="button" class="stage-nav stage-nav-prev" id="nav-prev" data-act="prev" title="上一张 (← / PageUp)">${ICONS.chevronLeft}</button>
      <button type="button" class="stage-nav stage-nav-next" id="nav-next" data-act="next" title="下一张 (→ / PageDown)">${ICONS.chevronRight}</button>

      <!-- Top-Left JPEGView EXIF / Info HUD -->
      <aside class="viewer-info-hud win-scroll" id="viewer-info-hud" hidden></aside>

      <!-- Right Floating JPEGView Real-Time Processing Panel -->
      <aside class="viewer-proc-panel win-scroll" id="viewer-proc-panel" hidden></aside>

      <!-- Right Floating OCR Drawer -->
      <aside class="viewer-ocr-panel win-scroll" id="viewer-ocr-panel" hidden></aside>

      <!-- Center Empty / Loading / Error State -->
      <div class="viewer-empty" id="viewer-empty" hidden></div>

      <!-- Bottom Translucent Navigation Bar + Crop Bar + GIF Controls + Filmstrip -->
      <footer class="viewer-bottom" id="viewer-bottom">
        <div class="crop-toolbar" id="crop-toolbar" hidden>
          <span class="crop-tag">裁剪模式</span>
          <div class="seg-group" id="crop-aspects">
            <button type="button" class="seg-btn" data-aspect="free">自由</button>
            <button type="button" class="seg-btn" data-aspect="orig">原比例</button>
            <button type="button" class="seg-btn" data-aspect="1:1">1:1</button>
            <button type="button" class="seg-btn" data-aspect="4:3">4:3</button>
            <button type="button" class="seg-btn" data-aspect="3:2">3:2</button>
            <button type="button" class="seg-btn" data-aspect="16:9">16:9</button>
          </div>
          <button type="button" class="v-pill-btn v-pill-primary" data-act="crop-apply">${ICONS.check}<span>应用 (Enter)</span></button>
          <button type="button" class="v-pill-btn" data-act="crop-cancel">取消 (Esc)</button>
        </div>

        <div class="gif-toolbar" id="gif-toolbar" hidden></div>

        <div class="viewer-nav-pill" id="viewer-nav-pill">
          <button type="button" class="v-icon-btn" data-act="prev" title="上一张 (←)">${ICONS.chevronLeft}</button>
          <button type="button" class="v-icon-btn" data-act="next" title="下一张 (→)">${ICONS.chevronRight}</button>
          <span class="v-sep"></span>
          <button type="button" class="v-icon-btn" data-act="zoom-out" title="缩小 (-)">${ICONS.zoomOut}</button>
          <button type="button" class="v-zoom-btn" data-act="zoom-toggle" id="btn-zoom-pct" title="切换适应窗口 / 100% (0)">100%</button>
          <button type="button" class="v-icon-btn" data-act="zoom-in" title="放大 (+)">${ICONS.zoomIn}</button>
          <button type="button" class="v-icon-btn" data-act="zoom-fit" title="适应窗口 (0)">${ICONS.fitScreen}</button>
          <button type="button" class="v-icon-btn" data-act="zoom-actual" title="100% 原始像素 (1)">${ICONS.oneToOne}</button>
          <span class="v-sep"></span>
          <button type="button" class="v-icon-btn" data-act="rotate-ccw" title="逆时针旋转 90° ([)">${ICONS.rotateCcw}</button>
          <button type="button" class="v-icon-btn" data-act="rotate-cw" title="顺时针旋转 90° (])">${ICONS.rotateCw}</button>
          <button type="button" class="v-icon-btn" data-act="flip-h" title="水平翻转 (H)">${ICONS.flipH}</button>
          <button type="button" class="v-icon-btn" data-act="flip-v" title="垂直翻转 (V)">${ICONS.flipV}</button>
          <span class="v-sep"></span>
          <button type="button" class="v-icon-btn" data-act="toggle-proc" id="btn-proc" title="实时调色与增强面板 (P)">${ICONS.sliders}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-crop" id="btn-crop" title="裁剪 (C)">${ICONS.crop}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-picker" id="btn-picker" title="取色放大镜 (K)">${ICONS.eyedropper}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-compare" id="btn-compare" title="原图分屏对比 (\\)">${ICONS.compare}</button>
          <button type="button" class="v-icon-btn" data-act="run-ocr" id="btn-ocr" title="离线 OCR 识字 (O)">${ICONS.ocr}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-info" id="btn-info" title="EXIF / 图片信息 HUD (I / F12)">${ICONS.info}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-filmstrip" id="btn-filmstrip" title="缩略图胶片条 (B)">${ICONS.filmstrip}</button>
          <button type="button" class="v-icon-btn" data-act="toggle-slideshow" id="btn-slideshow" title="幻灯片播放 (S)">${ICONS.play}</button>
          <span class="v-sep"></span>
          <button type="button" class="v-icon-btn" data-act="save-as" title="另存为 (Ctrl+Shift+S)">${ICONS.save}</button>
          <button type="button" class="v-icon-btn v-icon-danger" data-act="trash" title="移入回收站 (Delete)">${ICONS.trash}</button>
          <button type="button" class="v-icon-btn" data-act="more" title="更多操作 (右键)">${ICONS.more}</button>
        </div>

        <div class="viewer-filmstrip win-scroll" id="viewer-filmstrip" hidden></div>
      </footer>

      <!-- Transient Status Toast -->
      <div class="viewer-toast" id="viewer-toast" hidden></div>

      <!-- Inline Modal Container -->
      <div class="viewer-modal-backdrop" id="viewer-modal" hidden></div>
    </div>
  `;
}

export function syncTopbarAndNav(state: ViewerState): void {
  const shell = document.getElementById("viewer-shell");
  if (!shell) return;
  shell.classList.toggle("is-borderless", state.borderless || state.fullscreen);
  shell.classList.toggle("has-image", Boolean(state.asset));
  shell.classList.toggle("is-picker", state.pickerActive);
  shell.classList.toggle("is-crop", state.cropActive);

  const file = currentFile(state);
  const idxEl = document.getElementById("topbar-index");
  const titleEl = document.getElementById("topbar-title");
  const badgesEl = document.getElementById("topbar-badges");

  if (idxEl) {
    idxEl.textContent =
      state.playlist.length > 0 ? `${state.currentIndex + 1} / ${state.playlist.length}` : "";
    idxEl.hidden = state.playlist.length === 0;
  }
  if (titleEl) {
    titleEl.textContent = file ? file.name : "图片查看器";
  }
  if (badgesEl) {
    if (state.asset) {
      const sz = effectiveImageSize(state);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const pct = Math.round(state.zoom * dpr * 100);
      const modified = !isEditDefault(state.edit) || Boolean(state.appliedCrop);
      const parts = [
        `<span class="v-badge">${escHtml(state.asset.formatLabel)}</span>`,
        `<span class="v-badge v-mono">${sz.w} × ${sz.h}</span>`,
        `<span class="v-badge v-mono">${pct}%</span>`,
      ];
      if (state.metadata.fileSize) {
        parts.push(`<span class="v-badge v-mono">${formatBytes(state.metadata.fileSize)}</span>`);
      }
      if (state.asset.decodedByRust) {
        parts.push(`<span class="v-badge v-badge-rust">Rust</span>`);
      }
      if (modified) {
        parts.push(`<span class="v-badge v-badge-accent">已调色</span>`);
      }
      if (state.slideshowActive) {
        parts.push(`<span class="v-badge v-badge-accent">幻灯片</span>`);
      }
      badgesEl.innerHTML = parts.join("");
    } else {
      badgesEl.innerHTML = "";
    }
  }

  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const zoomBtn = document.getElementById("btn-zoom-pct");
  if (zoomBtn) {
    zoomBtn.textContent = `${Math.round(state.zoom * dpr * 100)}%`;
  }

  const setActive = (id: string, on: boolean) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("is-active", on);
  };
  setActive("btn-pin", state.alwaysOnTop || state.pinned);
  setActive("btn-borderless", state.borderless);
  setActive("btn-fullscreen", state.fullscreen);
  setActive("btn-proc", state.showProcessing);
  setActive("btn-crop", state.cropActive);
  setActive("btn-picker", state.pickerActive);
  setActive("btn-compare", state.showCompareSplit);
  setActive("btn-ocr", state.ocrActive);
  setActive("btn-info", state.showInfoHud);
  setActive("btn-filmstrip", state.showFilmstrip);
  setActive("btn-slideshow", state.slideshowActive);

  const slideBtn = document.getElementById("btn-slideshow");
  if (slideBtn) {
    slideBtn.innerHTML = state.slideshowActive ? ICONS.pause : ICONS.play;
  }

  const prevNav = document.getElementById("nav-prev");
  const nextNav = document.getElementById("nav-next");
  const multi = state.playlist.length > 1;
  if (prevNav) prevNav.hidden = !multi;
  if (nextNav) nextNav.hidden = !multi;

  // Crop toolbar
  const cropBar = document.getElementById("crop-toolbar");
  if (cropBar) {
    cropBar.hidden = !state.cropActive;
    cropBar.querySelectorAll<HTMLButtonElement>("[data-aspect]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.aspect === state.cropAspect);
    });
  }

  // GIF multi-frame toolbar
  const gifBar = document.getElementById("gif-toolbar");
  if (gifBar) {
    const gif = state.asset?.gif;
    if (gif && gif.frames.length > 1) {
      gifBar.hidden = false;
      gifBar.innerHTML = `
        <button type="button" class="v-icon-btn" data-act="gif-prev" title="上一帧 (,)">${ICONS.stepBack}</button>
        <button type="button" class="v-icon-btn" data-act="gif-play" title="播放/暂停 (Space)">${state.gifPlaying ? ICONS.pause : ICONS.play}</button>
        <button type="button" class="v-icon-btn" data-act="gif-next" title="下一帧 (.)">${ICONS.stepForward}</button>
        <span class="gif-counter v-mono">帧 ${state.gifFrameIndex + 1} / ${gif.frames.length}</span>
        <div class="seg-group">
          ${[0.25, 0.5, 1, 2]
            .map(
              (spd) =>
                `<button type="button" class="seg-btn ${state.gifSpeed === spd ? "is-active" : ""}" data-gif-speed="${spd}">${spd}x</button>`
            )
            .join("")}
        </div>
      `;
    } else {
      gifBar.hidden = true;
    }
  }

  // Empty / Error / Loading state
  const emptyEl = document.getElementById("viewer-empty");
  if (emptyEl) {
    if (state.loading) {
      emptyEl.hidden = false;
      emptyEl.innerHTML = `
        <div class="empty-card">
          <div class="v-spinner"></div>
          <div class="empty-title">正在解码图片…</div>
          <div class="empty-sub">${escHtml(file?.name ?? "")}</div>
        </div>
      `;
    } else if (state.errorMessage) {
      emptyEl.hidden = false;
      emptyEl.innerHTML = `
        <div class="empty-card">
          <div class="empty-icon-wrap is-err">${ICONS.image}</div>
          <div class="empty-title">无法显示此图片</div>
          <div class="empty-sub">${escHtml(state.errorMessage)}</div>
          <div class="empty-actions">
            <button type="button" class="v-pill-btn v-pill-primary" data-act="open">${ICONS.folderOpen}<span>打开其他图片</span></button>
            <button type="button" class="v-pill-btn" data-act="paste">${ICONS.clipboard}<span>粘贴剪贴板</span></button>
          </div>
        </div>
      `;
    } else if (!state.asset) {
      emptyEl.hidden = false;
      emptyEl.innerHTML = `
        <div class="empty-card">
          <div class="empty-icon-wrap">${ICONS.image}</div>
          <div class="empty-title">拖入图片或点击打开</div>
          <div class="empty-sub">支持 PNG / JPG / WebP / GIF / AVIF / SVG / HEIC / RAW / PSD / TGA / QOI / HDR</div>
          <div class="empty-actions">
            <button type="button" class="v-pill-btn v-pill-primary" data-act="open">${ICONS.folderOpen}<span>打开图片 (Ctrl+O)</span></button>
            <button type="button" class="v-pill-btn" data-act="paste">${ICONS.clipboard}<span>查看剪贴板 (Ctrl+V)</span></button>
          </div>
        </div>
      `;
    } else {
      emptyEl.hidden = true;
    }
  }
}

export function renderInfoHud(state: ViewerState): void {
  const el = document.getElementById("viewer-info-hud");
  if (!el) return;
  if (!state.showInfoHud || !state.asset) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const file = currentFile(state);
  const m = state.metadata;
  const sz = effectiveImageSize(state);
  const mp = ((sz.w * sz.h) / 1_000_000).toFixed(2);
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const g = gcd(sz.w, sz.h) || 1;
  const ratio = `${Math.round(sz.w / g)}:${Math.round(sz.h / g)}`;

  const rows: Array<[string, string, string?]> = [
    ["文件", file?.name ?? "剪贴板图片"],
    ["格式", `${m.format || state.asset.formatLabel}${m.bitDepth ? ` · ${m.bitDepth}bit` : ""}${m.colorType ? ` (${m.colorType})` : ""}`],
    ["尺寸", `${sz.w} × ${sz.h} px (${mp} MP · ${ratio})`],
  ];
  if (m.fileSize) rows.push(["大小", formatBytes(m.fileSize)]);
  if (file?.dir) rows.push(["目录", file.dir, file.path]);
  if (m.dateTime) rows.push(["拍摄时间", m.dateTime]);
  if (m.make || m.model) {
    const cam = [m.make, m.model].filter(Boolean).join(" ").trim();
    rows.push(["相机", cam]);
  }
  if (m.lens) rows.push(["镜头", m.lens]);

  const expParts = [
    m.focalLength ? `${m.focalLength}${m.focalLength35mm ? ` (35mm: ${m.focalLength35mm}mm)` : ""}` : "",
    m.fNumber ?? "",
    m.exposureTime ?? "",
    m.iso ? `ISO ${m.iso}` : "",
    m.exposureBias ?? "",
  ].filter(Boolean);
  if (expParts.length > 0) rows.push(["曝光参数", expParts.join(" · ")]);
  if (m.meteringMode) rows.push(["测光", m.meteringMode]);
  if (m.whiteBalance) rows.push(["白平衡", m.whiteBalance]);
  if (m.flash) rows.push(["闪光灯", m.flash]);
  if (m.colorSpace) rows.push(["色彩空间", m.colorSpace]);
  if (m.software) rows.push(["软件", m.software]);
  if (m.gpsDms) {
    const alt = typeof m.gpsAltitude === "number" ? ` · 海拔 ${m.gpsAltitude.toFixed(1)} m` : "";
    rows.push(["GPS", `${m.gpsDms}${alt}`, `${m.gpsLat ?? ""}, ${m.gpsLon ?? ""}`]);
  }
  if (m.comment) rows.push(["备注", m.comment]);

  el.innerHTML = `
    <div class="hud-head">
      <span class="hud-title">EXIF 与图像信息</span>
      <button type="button" class="v-icon-btn v-icon-sm" data-act="toggle-info" title="关闭 (I)">${ICONS.close}</button>
    </div>
    <div class="hud-hist-wrap">
      <canvas id="hud-hist-canvas" width="256" height="58"></canvas>
      ${
        state.histogram
          ? `<div class="hud-hist-stats v-mono">
              <span>均亮 ${state.histogram.meanLuma.toFixed(0)}</span>
              <span>暗溢 ${state.histogram.shadowClipPct.toFixed(1)}%</span>
              <span>高溢 ${state.histogram.highlightClipPct.toFixed(1)}%</span>
            </div>`
          : ""
      }
    </div>
    <dl class="hud-dl">
      ${rows
        .map(
          ([k, v, copyVal]) => `
        <div class="hud-row">
          <dt>${escHtml(k)}</dt>
          <dd class="${copyVal ? "is-copyable" : ""}" ${
            copyVal ? `data-copy-text="${escHtml(copyVal)}" title="点击复制"` : ""
          }>${escHtml(v)}</dd>
        </div>`
        )
        .join("")}
    </dl>
  `;

  const histCanvas = document.getElementById("hud-hist-canvas") as HTMLCanvasElement | null;
  if (histCanvas) {
    renderHistogramCanvas(histCanvas, state.histogram);
  }
}

export function renderProcessingPanel(state: ViewerState): void {
  const el = document.getElementById("viewer-proc-panel");
  if (!el) return;
  if (!state.showProcessing || !state.asset) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const e = state.edit;
  const ldcOn = e.ldcShadows > 0.01 || e.ldcHighlights > 0.01;
  const mod = !isEditDefault(e) || Boolean(state.appliedCrop);

  el.innerHTML = `
    <div class="hud-head">
      <span class="hud-title">实时图像增强 · Rust WASM</span>
      <div class="hud-head-actions">
        <button type="button" class="v-icon-btn v-icon-sm" data-act="undo" ${
          state.undoStack.length === 0 ? "disabled" : ""
        } title="撤销 (Ctrl+Z)">${ICONS.undo}</button>
        <button type="button" class="v-icon-btn v-icon-sm" data-act="redo" ${
          state.redoStack.length === 0 ? "disabled" : ""
        } title="重做 (Ctrl+Y)">${ICONS.redo}</button>
        <button type="button" class="v-icon-btn v-icon-sm" data-act="reset-edits" ${
          !mod ? "disabled" : ""
        } title="重置全部参数 (R)">${ICONS.reset}</button>
        <button type="button" class="v-icon-btn v-icon-sm" data-act="toggle-proc" title="关闭 (P)">${ICONS.close}</button>
      </div>
    </div>

    <div class="proc-quick-grid">
      <button type="button" class="proc-chip ${e.autoCorrect ? "is-active" : ""}" data-act="toggle-acc" title="自动对比与色偏校正 (F5)">
        ${ICONS.wand}<span>ACC 自动</span><kbd>F5</kbd>
      </button>
      <button type="button" class="proc-chip ${ldcOn ? "is-active" : ""}" data-act="toggle-ldc" title="局部明暗动态平衡 (F6)">
        ${ICONS.sun}<span>LDC 明暗</span><kbd>F6</kbd>
      </button>
      <button type="button" class="proc-chip ${e.landscape ? "is-active" : ""}" data-act="toggle-landscape" title="风景增强模式 (L)">
        ${ICONS.mountain}<span>风景增强</span><kbd>L</kbd>
      </button>
      <button type="button" class="proc-chip ${state.showCompareSplit ? "is-active" : ""}" data-act="toggle-compare" title="分屏对比原图 (\\)">
        ${ICONS.compare}<span>原图对比</span><kbd>\\</kbd>
      </button>
    </div>

    <div class="hud-hist-wrap">
      <canvas id="proc-hist-canvas" width="256" height="54"></canvas>
    </div>

    <div class="proc-section-title">基础光影与色彩</div>
    ${sliderRow("brightness", "曝光 / 亮度", -1, 1, 0.02, e.brightness, 0)}
    ${sliderRow("contrast", "对比度 (Ctrl +/-)", -1, 1, 0.02, e.contrast, 0)}
    ${sliderRow("gamma", "伽马 Gamma", 0.25, 2.5, 0.05, e.gamma, 1)}
    ${sliderRow("saturation", "饱和度", -1, 1, 0.02, e.saturation, 0)}

    <div class="proc-section-title">LDC 局部明暗校正 & USM 锐化</div>
    ${sliderRow("ldcShadows", "提亮暗部 (Shadows)", 0, 1, 0.02, e.ldcShadows, 0)}
    ${sliderRow("ldcHighlights", "压暗高光 (Highlights)", 0, 1, 0.02, e.ldcHighlights, 0)}
    ${sliderRow("sharpness", "USM 锐化 (Alt +/-)", 0, 2, 0.04, e.sharpness, 0)}

    <div class="proc-section-title">三轴色彩平衡 (JPEGView)</div>
    ${sliderRow("cyanRed", "青色 ⇄ 红色 (C–R)", -1, 1, 0.02, e.cyanRed, 0)}
    ${sliderRow("magentaGreen", "品红 ⇄ 绿色 (M–G)", -1, 1, 0.02, e.magentaGreen, 0)}
    ${sliderRow("yellowBlue", "黄色 ⇄ 蓝色 (Y–B)", -1, 1, 0.02, e.yellowBlue, 0)}

    <div class="proc-section-title">自由拉直与透视校正</div>
    ${sliderRow("freeAngle", "拉直角度", -45, 45, 0.2, e.freeAngle, 0)}
    ${sliderRow("perspH", "水平透视 (梯形)", -0.4, 0.4, 0.01, e.perspH, 0)}
    ${sliderRow("perspV", "垂直透视 (梯形)", -0.4, 0.4, 0.01, e.perspV, 0)}
    <label class="proc-check">
      <input type="checkbox" data-bool="autoCropRotated" ${e.autoCropRotated ? "checked" : ""} />
      <span>拉直 / 透视后自动裁剪黑边</span>
    </label>

    <div class="proc-section-title">通道检视</div>
    <div class="seg-group proc-channels">
      ${[
        [0, "彩色"],
        [1, "灰度"],
        [2, "R"],
        [3, "G"],
        [4, "B"],
        [5, "反色"],
      ]
        .map(
          ([m, lbl]) =>
            `<button type="button" class="seg-btn ${e.channelMode === m ? "is-active" : ""}" data-channel="${m}">${lbl}</button>`
        )
        .join("")}
    </div>

    <div class="proc-footer-actions">
      <button type="button" class="v-pill-btn" data-act="copy-img" title="复制处理后图片 (Ctrl+C)">${ICONS.copy}<span>复制</span></button>
      <button type="button" class="v-pill-btn v-pill-primary" data-act="save-as" title="另存为 (Ctrl+Shift+S)">${ICONS.save}<span>导出保存</span></button>
    </div>
  `;

  const histCanvas = document.getElementById("proc-hist-canvas") as HTMLCanvasElement | null;
  if (histCanvas) {
    renderHistogramCanvas(histCanvas, state.histogram);
  }
}

export function updateHistogramCanvases(state: ViewerState): void {
  const h1 = document.getElementById("proc-hist-canvas") as HTMLCanvasElement | null;
  if (h1) renderHistogramCanvas(h1, state.histogram);
  const h2 = document.getElementById("hud-hist-canvas") as HTMLCanvasElement | null;
  if (h2) renderHistogramCanvas(h2, state.histogram);
}

export function renderFilmstrip(state: ViewerState): void {
  const el = document.getElementById("viewer-filmstrip");
  if (!el) return;
  if (!state.showFilmstrip || state.playlist.length <= 1) {
    el.hidden = true;
    return;
  }
  el.hidden = false;

  // Render bounded window around active item for 1000+ folder speed
  const total = state.playlist.length;
  const maxRender = 140;
  let start = 0;
  let end = total;
  if (total > maxRender) {
    start = Math.max(0, state.currentIndex - Math.floor(maxRender / 2));
    end = Math.min(total, start + maxRender);
    start = Math.max(0, end - maxRender);
  }

  const html: string[] = [];
  for (let i = start; i < end; i++) {
    const item = state.playlist[i];
    const active = i === state.currentIndex;
    const src = item.thumbUrl || item.dataUrl || "";
    html.push(`
      <button
        type="button"
        class="film-item ${active ? "is-active" : ""}"
        data-film-idx="${i}"
        title="${escHtml(item.name)}"
      >
        ${
          src
            ? `<img src="${escHtml(src)}" alt="" loading="lazy" decoding="async" />`
            : `<span class="film-fallback">${escHtml(item.ext.toUpperCase() || "IMG")}</span>`
        }
      </button>
    `);
  }
  el.innerHTML = html.join("");

  const activeBtn = el.querySelector<HTMLElement>(".film-item.is-active");
  if (activeBtn) {
    activeBtn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }
}

export function renderOcrPanel(state: ViewerState): void {
  const el = document.getElementById("viewer-ocr-panel");
  if (!el) return;
  if (!state.ocrActive) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  if (state.ocrLoading) {
    el.innerHTML = `
      <div class="hud-head">
        <span class="hud-title">离线 OCR 文字识别</span>
        <button type="button" class="v-icon-btn v-icon-sm" data-act="ocr-close">${ICONS.close}</button>
      </div>
      <div class="ocr-loading"><div class="v-spinner"></div><span>正在识别图中文字…</span></div>
    `;
    return;
  }
  const text = state.ocrResult?.text?.trim() ?? "";
  const engine = state.ocrResult?.engine ?? "system";
  const elapsed = state.ocrResult?.elapsedMs ?? 0;
  el.innerHTML = `
    <div class="hud-head">
      <span class="hud-title">离线 OCR · ${escHtml(engine)} (${elapsed}ms)</span>
      <div class="hud-head-actions">
        <button type="button" class="v-pill-btn v-pill-primary v-pill-sm" data-act="ocr-copy" ${
          !text ? "disabled" : ""
        }>${ICONS.copy}<span>复制全部</span></button>
        <button type="button" class="v-icon-btn v-icon-sm" data-act="ocr-close">${ICONS.close}</button>
      </div>
    </div>
    ${
      text
        ? `<textarea class="ocr-textarea win-scroll" readonly>${escHtml(text)}</textarea>`
        : `<div class="ocr-empty">未在图片中识别到文字内容</div>`
    }
  `;
}

export function renderModal(state: ViewerState): void {
  const el = document.getElementById("viewer-modal");
  if (!el) return;
  if (state.activeModal === "none") {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  const file = currentFile(state);

  if (state.activeModal === "rename" && file) {
    el.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-title">重命名文件</div>
        <input type="text" class="modal-input" id="rename-input" value="${escHtml(file.name)}" />
        <div class="modal-actions">
          <button type="button" class="v-pill-btn" data-act="modal-close">取消</button>
          <button type="button" class="v-pill-btn v-pill-primary" data-act="rename-confirm">确认重命名</button>
        </div>
      </div>
    `;
    const input = document.getElementById("rename-input") as HTMLInputElement | null;
    if (input) {
      input.focus();
      const dot = file.name.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : file.name.length);
    }
  } else if (state.activeModal === "saveAs") {
    const defFmt = state.settings.defaultExportFormat;
    const defQ = state.settings.jpegQuality;
    el.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-title">导出保存图片</div>
        <div class="modal-field">
          <label>输出格式</label>
          <div class="seg-group" id="save-fmt-group">
            ${(["png", "jpeg", "webp", "bmp", "qoi", "tga"] as ExportFormat[])
              .map(
                (f) =>
                  `<button type="button" class="seg-btn ${f === defFmt ? "is-active" : ""}" data-save-fmt="${f}">${f.toUpperCase()}</button>`
              )
              .join("")}
          </div>
        </div>
        <div class="modal-field" id="save-quality-wrap" ${
          defFmt === "jpeg" || defFmt === "webp" ? "" : "hidden"
        }>
          <div class="proc-row-head">
            <label>压缩质量</label>
            <span class="v-mono" id="save-quality-val">${defQ}%</span>
          </div>
          <input type="range" class="proc-slider" id="save-quality-input" min="10" max="100" step="1" value="${defQ}" />
        </div>
        <div class="modal-actions">
          <button type="button" class="v-pill-btn" data-act="modal-close">取消</button>
          <button type="button" class="v-pill-btn v-pill-primary" data-act="saveas-confirm">${ICONS.save}<span>选择保存位置…</span></button>
        </div>
      </div>
    `;
  } else if (state.activeModal === "trashConfirm" && file) {
    el.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-title">移入回收站？</div>
        <div class="modal-desc">文件 <strong>${escHtml(file.name)}</strong> 将被移至系统回收站，可随时还原。</div>
        <div class="modal-actions">
          <button type="button" class="v-pill-btn" data-act="modal-close">取消</button>
          <button type="button" class="v-pill-btn v-pill-danger" data-act="trash-confirm">${ICONS.trash}<span>移入回收站</span></button>
        </div>
      </div>
    `;
  } else if (state.activeModal === "shortcuts") {
    const groups: Array<[string, Array<[string, string]>]> = [
      [
        "浏览与缩放",
        [
          ["← / → / PageUp / PageDown", "上一张 / 下一张"],
          ["Home / End", "第一张 / 最后一张"],
          ["滚轮 / + / -", "光标中心缩放"],
          ["0 / 双击画布", "切换适应窗口 ↔ 100%"],
          ["1", "100% 原始像素"],
          ["F / Enter / F11", "切换全屏"],
          ["Shift + F11", "切换极简无边框"],
          ["Shift + F12 / T", "置顶并钉住窗口"],
        ],
      ],
      [
        "JPEGView 实时增强",
        [
          ["P", "打开/关闭实时调色面板"],
          ["F5", "自动对比与色偏校正 (ACC)"],
          ["F6", "局部明暗平衡 (LDC)"],
          ["L", "风景增强模式"],
          ["Ctrl + +/-", "微调对比度"],
          ["Alt + +/-", "微调 USM 锐化"],
          ["[ / ]", "逆/顺时针旋转 90°"],
          ["H / V", "水平 / 垂直翻转"],
          ["\\ 或按住 Space", "原图分屏 / 瞬时对比"],
          ["Ctrl+Z / Ctrl+Y / R", "撤销 / 重做 / 全部重置"],
        ],
      ],
      [
        "工具与文件",
        [
          ["I / F12", "EXIF / GPS / 直方图 HUD"],
          ["C / K / O", "裁剪 / 取色放大镜 / 离线 OCR"],
          ["B / S", "胶片缩略图条 / 幻灯片"],
          ["Ctrl+O / Ctrl+V", "打开文件 / 粘贴剪贴板"],
          ["Ctrl+C / Ctrl+Shift+S", "复制图像 / 导出另存为"],
          ["F2 / Delete", "重命名 / 移入回收站"],
        ],
      ],
    ];
    el.innerHTML = `
      <div class="modal-card modal-wide win-scroll" role="dialog" aria-modal="true">
        <div class="hud-head">
          <span class="modal-title" style="margin:0">JPEGView 快捷键速查</span>
          <button type="button" class="v-icon-btn v-icon-sm" data-act="modal-close">${ICONS.close}</button>
        </div>
        <div class="shortcut-grid">
          ${groups
            .map(
              ([title, items]) => `
            <div class="shortcut-group">
              <div class="proc-section-title">${escHtml(title)}</div>
              ${items
                .map(
                  ([k, d]) =>
                    `<div class="sc-row"><kbd>${escHtml(k)}</kbd><span>${escHtml(d)}</span></div>`
                )
                .join("")}
            </div>`
            )
            .join("")}
        </div>
      </div>
    `;
  }
}

export function bindUiPanelDelegation(
  root: HTMLElement,
  state: ViewerState,
  actions: UiPanelActions
): void {
  // Drag window by topbar drag zone
  const dragEl = root.querySelector("#topbar-drag");
  dragEl?.addEventListener("mousedown", (e) => {
    if ((e as MouseEvent).button !== 0) return;
    if ((e as MouseEvent).detail === 2) {
      actions.onToggleMaximize();
      return;
    }
    actions.onStartWindowDrag();
  });

  // Delegated click handler
  root.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Backdrop click closes modal
    if (target.id === "viewer-modal") {
      actions.onCloseModal();
      return;
    }

    const copyTarget = target.closest<HTMLElement>("[data-copy-text]");
    if (copyTarget?.dataset.copyText) {
      actions.onCopyText(copyTarget.dataset.copyText, "已复制到剪贴板");
      return;
    }

    const filmBtn = target.closest<HTMLElement>("[data-film-idx]");
    if (filmBtn?.dataset.filmIdx !== undefined) {
      actions.onSelectIndex(Number(filmBtn.dataset.filmIdx));
      return;
    }

    const aspectBtn = target.closest<HTMLElement>("[data-aspect]");
    if (aspectBtn?.dataset.aspect) {
      actions.onSetCropAspect(aspectBtn.dataset.aspect as ViewerState["cropAspect"]);
      return;
    }

    const chanBtn = target.closest<HTMLElement>("[data-channel]");
    if (chanBtn?.dataset.channel !== undefined) {
      actions.onSetChannelMode(Number(chanBtn.dataset.channel) as 0 | 1 | 2 | 3 | 4 | 5);
      return;
    }

    const gifSpeedBtn = target.closest<HTMLElement>("[data-gif-speed]");
    if (gifSpeedBtn?.dataset.gifSpeed) {
      actions.onGifSpeed(Number(gifSpeedBtn.dataset.gifSpeed));
      return;
    }

    const saveFmtBtn = target.closest<HTMLElement>("[data-save-fmt]");
    if (saveFmtBtn?.dataset.saveFmt) {
      const grp = document.getElementById("save-fmt-group");
      grp?.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("is-active"));
      saveFmtBtn.classList.add("is-active");
      const qWrap = document.getElementById("save-quality-wrap");
      const fmt = saveFmtBtn.dataset.saveFmt;
      if (qWrap) qWrap.hidden = fmt !== "jpeg" && fmt !== "webp";
      return;
    }

    const actEl = target.closest<HTMLElement>("[data-act]");
    if (!actEl) return;
    const act = actEl.dataset.act;
    switch (act) {
      case "open":
        actions.onOpenFile();
        break;
      case "paste":
        actions.onPasteClipboard();
        break;
      case "prev":
        actions.onPrev();
        break;
      case "next":
        actions.onNext();
        break;
      case "zoom-in":
        actions.onZoomIn();
        break;
      case "zoom-out":
        actions.onZoomOut();
        break;
      case "zoom-fit":
        actions.onZoomFit();
        break;
      case "zoom-actual":
        actions.onZoomActual();
        break;
      case "zoom-toggle":
        if (state.zoomMode === "actual") actions.onZoomFit();
        else actions.onZoomActual();
        break;
      case "rotate-cw":
        actions.onRotateCw();
        break;
      case "rotate-ccw":
        actions.onRotateCcw();
        break;
      case "flip-h":
        actions.onFlipH();
        break;
      case "flip-v":
        actions.onFlipV();
        break;
      case "toggle-proc":
        actions.onToggleProcessing();
        break;
      case "toggle-info":
        actions.onToggleInfo();
        break;
      case "toggle-filmstrip":
        actions.onToggleFilmstrip();
        break;
      case "toggle-slideshow":
        actions.onToggleSlideshow();
        break;
      case "toggle-compare":
        actions.onToggleCompareSplit();
        break;
      case "toggle-crop":
        actions.onToggleCrop();
        break;
      case "crop-apply":
        actions.onApplyCrop();
        break;
      case "crop-cancel":
        actions.onCancelCrop();
        break;
      case "toggle-picker":
        actions.onTogglePicker();
        break;
      case "run-ocr":
        actions.onRunOcr();
        break;
      case "ocr-close":
        actions.onCloseOcr();
        break;
      case "ocr-copy":
        actions.onCopyOcrText();
        break;
      case "pin":
        actions.onTogglePin();
        break;
      case "borderless":
        actions.onToggleBorderless();
        break;
      case "fullscreen":
        actions.onToggleFullscreen();
        break;
      case "minimize":
        actions.onMinimize();
        break;
      case "maximize":
        actions.onToggleMaximize();
        break;
      case "close":
        actions.onCloseWindow();
        break;
      case "more":
        actions.onOpenContextMenu();
        break;
      case "toggle-acc":
        actions.onToggleAutoCorrect();
        break;
      case "toggle-ldc":
        actions.onToggleLdc();
        break;
      case "toggle-landscape":
        actions.onToggleLandscape();
        break;
      case "reset-edits":
        actions.onResetEdits();
        break;
      case "undo":
        actions.onUndo();
        break;
      case "redo":
        actions.onRedo();
        break;
      case "save-as":
        actions.onSaveAsOpen();
        break;
      case "copy-img":
        actions.onCopyImage();
        break;
      case "trash":
        actions.onTrashCurrent();
        break;
      case "gif-play":
        actions.onGifTogglePlay();
        break;
      case "gif-prev":
        actions.onGifStep(-1);
        break;
      case "gif-next":
        actions.onGifStep(1);
        break;
      case "modal-close":
        actions.onCloseModal();
        break;
      case "rename-confirm": {
        const inp = document.getElementById("rename-input") as HTMLInputElement | null;
        if (inp?.value.trim()) actions.onConfirmRename(inp.value.trim());
        break;
      }
      case "saveas-confirm": {
        const activeFmt =
          document
            .querySelector<HTMLElement>("#save-fmt-group .seg-btn.is-active")
            ?.dataset.saveFmt ?? "png";
        const qInp = document.getElementById("save-quality-input") as HTMLInputElement | null;
        actions.onConfirmSaveAs(activeFmt as ExportFormat, Number(qInp?.value ?? 92));
        break;
      }
      case "trash-confirm":
        actions.onConfirmTrash();
        break;
      case "open-settings":
        actions.onOpenSettings();
        break;
    }
  });

  // Live slider input & double-click reset
  root.addEventListener("input", (e) => {
    const inp = e.target as HTMLInputElement | null;
    if (!inp) return;
    if (inp.id === "save-quality-input") {
      const valEl = document.getElementById("save-quality-val");
      if (valEl) valEl.textContent = `${inp.value}%`;
      return;
    }
    const key = inp.dataset.slider;
    if (!key) return;
    const val = Number(inp.value);
    const valEl = root.querySelector<HTMLElement>(`[data-val-for="${key}"]`);
    if (valEl) valEl.textContent = fmtSliderVal(key, val);
    actions.onEditSlider(key, val, true);
  });

  root.addEventListener("change", (e) => {
    const inp = e.target as HTMLInputElement | null;
    if (!inp) return;
    if (inp.dataset.slider) {
      actions.onEditSlider(inp.dataset.slider, Number(inp.value), false);
    } else if (inp.dataset.bool) {
      actions.onEditBool(inp.dataset.bool, inp.checked);
    }
  });

  root.addEventListener("dblclick", (e) => {
    const inp = e.target as HTMLInputElement | null;
    if (!inp?.dataset.slider || inp.dataset.default === undefined) return;
    const defVal = Number(inp.dataset.default);
    inp.value = String(defVal);
    const valEl = root.querySelector<HTMLElement>(`[data-val-for="${inp.dataset.slider}"]`);
    if (valEl) valEl.textContent = fmtSliderVal(inp.dataset.slider, defVal);
    actions.onEditSlider(inp.dataset.slider, defVal, false);
  });

  // Rename Enter shortcut inside modal
  root.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.id === "rename-input" && e.key === "Enter") {
      e.preventDefault();
      const val = (target as HTMLInputElement).value.trim();
      if (val) actions.onConfirmRename(val);
    }
  });
}
