import { ICONS } from "./icons";
import {
  bindThemeSync,
  clearRecentFiles,
  escHtml,
  extractDir,
  extractExt,
  extractName,
  getLukit,
  isInsideLukitHost,
  loadRecentFiles,
  loadSettings,
  openViewerWindow,
  pickImageFiles,
} from "./sdk";
import { mountSettingsView } from "./settings";
import { SUPPORTED_IMAGE_EXTENSIONS, type RecentFileEntry } from "./types";

const lukit = getLukit({ bindEscapeKey: false });

let recentFiles: RecentFileEntry[] = [];
let filterQuery = "";
let selectedIdx = 0;
let assocRegistered = false;
let assocCount = 0;
let autoHeightStop: (() => void) | null = null;
let inSettingsMode = false;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

async function launchWithFiles(
  files: Array<{
    path: string;
    name?: string;
    ext?: string;
    dir?: string;
    fileUrl?: string | null;
    thumbUrl?: string | null;
  }>
): Promise<void> {
  const settings = await loadSettings(lukit);
  await openViewerWindow(lukit, { files }, settings);
  lukit.escape();
}

async function launchWithClipboard(preloadedDataUrl?: string): Promise<void> {
  const settings = await loadSettings(lukit);
  let dataUrl = preloadedDataUrl;
  if (!dataUrl) {
    const clip = await lukit.clipboard.readImage({ encoding: "dataUrl" }).catch(() => null);
    dataUrl = clip?.dataUrl;
  }
  if (!dataUrl) {
    await openViewerWindow(lukit, { openDialog: false }, settings);
    lukit.escape();
    return;
  }
  await openViewerWindow(
    lukit,
    { clipboardDataUrl: dataUrl, clipboardName: "剪贴板图片.png" },
    settings
  );
  lukit.escape();
}

async function handleEnterAttachment(attachment: unknown): Promise<boolean> {
  if (!isRecord(attachment)) return false;

  if (attachment.kind === "files" && Array.isArray(attachment.files)) {
    const picked: Array<{ path: string; name?: string; ext?: string; dir?: string }> = [];
    for (const f of attachment.files) {
      if (!isRecord(f) || typeof f.path !== "string") continue;
      const ext = (typeof f.ext === "string" ? f.ext : extractExt(f.path)).toLowerCase();
      if (SUPPORTED_IMAGE_EXTENSIONS.includes(ext as never)) {
        picked.push({
          path: f.path,
          name: typeof f.name === "string" ? f.name : extractName(f.path),
          ext,
          dir: extractDir(f.path),
        });
      }
    }
    if (picked.length > 0) {
      await launchWithFiles(picked);
      return true;
    }
  }

  if (attachment.kind === "image") {
    if (typeof attachment.filePath === "string" && attachment.filePath) {
      await launchWithFiles([{ path: attachment.filePath }]);
      return true;
    }
    const url =
      typeof attachment.dataUrl === "string"
        ? attachment.dataUrl
        : typeof attachment.thumbDataUrl === "string"
          ? attachment.thumbDataUrl
          : "";
    if (url) {
      await launchWithClipboard(url);
      return true;
    }
  }

  return false;
}

function getFilteredRecent(): RecentFileEntry[] {
  const q = filterQuery.trim().toLowerCase();
  if (!q) return recentFiles;
  return recentFiles.filter(
    (r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)
  );
}

function renderLauncherHub(): void {
  const app = document.getElementById("app");
  if (!app || inSettingsMode) return;
  document.body.className = "page-main";

  const filtered = getFilteredRecent();
  if (selectedIdx >= filtered.length) {
    selectedIdx = Math.max(0, filtered.length - 1);
  }

  app.innerHTML = `
    <div class="hub-root">
      <div class="hub-actions-grid">
        <button type="button" class="hub-card hub-card-primary" data-hub="open">
          <span class="hub-card-icon">${ICONS.folderOpen}</span>
          <span class="hub-card-body">
            <span class="hub-card-title">打开本地图片</span>
            <span class="hub-card-sub">支持目录连续浏览、PSD/RAW/HEIC/TGA/HDR</span>
          </span>
          <kbd class="hub-kbd">Enter</kbd>
        </button>

        <button type="button" class="hub-card" data-hub="clipboard">
          <span class="hub-card-icon">${ICONS.clipboard}</span>
          <span class="hub-card-body">
            <span class="hub-card-title">查看剪贴板图片</span>
            <span class="hub-card-sub">直接调色、取色、裁剪或 OCR</span>
          </span>
          <kbd class="hub-kbd">Ctrl+V</kbd>
        </button>

        <button type="button" class="hub-card" data-hub="empty-win">
          <span class="hub-card-icon">${ICONS.image}</span>
          <span class="hub-card-body">
            <span class="hub-card-title">打开独立查看窗</span>
            <span class="hub-card-sub">拖入任意图片文件即刻预览</span>
          </span>
          <kbd class="hub-kbd">Alt+Shift+I</kbd>
        </button>

        <button type="button" class="hub-card" data-hub="settings">
          <span class="hub-card-icon">${ICONS.settings}</span>
          <span class="hub-card-body">
            <span class="hub-card-title">偏好与系统默认关联</span>
            <span class="hub-card-sub">${
              assocRegistered
                ? `已注册 ${assocCount} 种格式到系统「打开方式」`
                : "未注册系统文件关联 · 点击一键配置"
            }</span>
          </span>
          <span class="hub-dot ${assocRegistered ? "is-ok" : ""}"></span>
        </button>
      </div>

      <div class="hub-section-head">
        <span>最近查看${filtered.length > 0 ? ` (${filtered.length})` : ""}</span>
        ${
          recentFiles.length > 0
            ? `<button type="button" class="hub-link-btn" data-hub="clear-recent">清空记录</button>`
            : ""
        }
      </div>

      <div class="hub-recent-list win-scroll">
        ${
          filtered.length === 0
            ? `<div class="hub-empty">暂无最近记录 · 将图片拖入 Lukit 搜索框，或点击「打开本地图片」开始使用</div>`
            : filtered
                .map(
                  (item, idx) => `
              <button
                type="button"
                class="hub-recent-row ${idx === selectedIdx ? "is-selected" : ""}"
                data-recent-idx="${idx}"
              >
                <span class="hub-ext-pill">${escHtml(item.ext.toUpperCase() || "IMG")}</span>
                <span class="hub-recent-meta">
                  <span class="hub-recent-name">${escHtml(item.name)}</span>
                  <span class="hub-recent-dir">${escHtml(item.dir)}</span>
                </span>
              </button>`
                )
                .join("")
        }
      </div>

      <div class="hub-footer">
        <span>Rust WASM 引擎：ACC 自动校色 (F5) · LDC 局部明暗 (F6) · USM 锐化 · 透视拉直 · EXIF/GPS</span>
      </div>
    </div>
  `;

  if (!autoHeightStop) {
    autoHeightStop = lukit.window.observeAutoHeight(app, {
      minHeight: 340,
      maxHeight: 540,
      padding: 8,
    });
  }
}

async function openRecentEntry(entry: RecentFileEntry): Promise<void> {
  // Opening recent file from launcher: first try host media scope; if not yet granted, prompt picker
  const urls = await lukit.media.getUrls(entry.path, 256).catch(() => null);
  if (urls) {
    await launchWithFiles([
      {
        path: entry.path,
        name: entry.name,
        ext: entry.ext,
        dir: entry.dir,
        fileUrl: urls.fileUrl,
        thumbUrl: urls.thumbUrl,
      },
    ]);
  } else {
    const picked = await pickImageFiles(lukit, true);
    if (picked.length > 0) await launchWithFiles(picked);
  }
}

async function openInlineSettings(): Promise<void> {
  inSettingsMode = true;
  if (autoHeightStop) {
    autoHeightStop();
    autoHeightStop = null;
  }
  lukit.window.resetHeight();
  const app = document.getElementById("app");
  if (!app) return;
  document.body.className = "page-settings";
  await mountSettingsView(lukit, app, () => {
    inSettingsMode = false;
    void refreshHubData().then(renderLauncherHub);
  });
}

async function refreshHubData(): Promise<void> {
  if (!isInsideLukitHost()) return;
  const [recent, assoc] = await Promise.all([
    loadRecentFiles(lukit),
    lukit.fileAssociations.getStatus().catch(() => null),
  ]);
  recentFiles = recent;
  assocRegistered = Boolean(assoc?.registered);
  assocCount = assoc?.extensions?.length ?? 0;
}

function init(): void {
  bindThemeSync(lukit);

  const app = document.getElementById("app");
  app?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target || inSettingsMode) return;

    const recentBtn = target.closest<HTMLElement>("[data-recent-idx]");
    if (recentBtn?.dataset.recentIdx !== undefined) {
      const filtered = getFilteredRecent();
      const item = filtered[Number(recentBtn.dataset.recentIdx)];
      if (item) void openRecentEntry(item);
      return;
    }

    const actBtn = target.closest<HTMLElement>("[data-hub]");
    if (!actBtn) return;
    switch (actBtn.dataset.hub) {
      case "open":
        void pickImageFiles(lukit, true).then((files) => {
          if (files.length > 0) void launchWithFiles(files);
        });
        break;
      case "clipboard":
        void launchWithClipboard();
        break;
      case "empty-win":
        void loadSettings(lukit).then((s) =>
          openViewerWindow(lukit, {}, s).then(() => lukit.escape())
        );
        break;
      case "settings":
        void openInlineSettings();
        break;
      case "clear-recent":
        void clearRecentFiles(lukit).then(() => {
          recentFiles = [];
          renderLauncherHub();
        });
        break;
    }
  });

  // Keyboard navigation inside Lukit launcher
  lukit.input.configure({
    debounceMs: 60,
    emitDuringComposition: false,
    forwardKeys: ["ArrowUp", "ArrowDown"],
  });

  lukit.onInput((val) => {
    if (inSettingsMode) return;
    filterQuery = val;
    selectedIdx = 0;
    renderLauncherHub();
  });

  lukit.input.onKeyDown((ev) => {
    if (inSettingsMode) return;
    const list = getFilteredRecent();
    if (list.length === 0) return;
    if (ev.key === "ArrowDown") {
      selectedIdx = (selectedIdx + 1) % list.length;
      renderLauncherHub();
    } else if (ev.key === "ArrowUp") {
      selectedIdx = (selectedIdx - 1 + list.length) % list.length;
      renderLauncherHub();
    }
  });

  lukit.input.onSubmit(() => {
    if (inSettingsMode) return;
    const list = getFilteredRecent();
    if (list.length > 0 && filterQuery.trim()) {
      void openRecentEntry(list[selectedIdx]);
      return;
    }
    void pickImageFiles(lukit, true).then((files) => {
      if (files.length > 0) void launchWithFiles(files);
    });
  });

  window.addEventListener("keydown", (e) => {
    if (inSettingsMode) return;
    if (e.key === "Escape" && !e.defaultPrevented) {
      lukit.escape();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      e.preventDefault();
      void launchWithClipboard();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void pickImageFiles(lukit, true).then((files) => {
        if (files.length > 0) void launchWithFiles(files);
      });
    }
  });

  lukit.onEnter(async (ev) => {
    const route = (ev.route || "").replace(/^\/+/, "");
    if (ev.featureCode === "settings" || route === "settings") {
      await openInlineSettings();
      return;
    }
    inSettingsMode = false;

    // 1. If entered with image/file attachment, open standalone viewer immediately!
    if (ev.attachment && (await handleEnterAttachment(ev.attachment))) {
      return;
    }

    // 2. Otherwise render the Fluent 2 quick-open hub
    await refreshHubData();
    renderLauncherHub();
  });

  lukit.onRouteChange((ev) => {
    const route = (ev.route || "").replace(/^\/+/, "");
    if (route === "settings") {
      void openInlineSettings();
    } else {
      inSettingsMode = false;
      void refreshHubData().then(renderLauncherHub);
    }
  });

  // Paint launcher immediately for zero-latency feel, then hydrate recent/association data
  renderLauncherHub();
  void refreshHubData().then(() => {
    if (!inSettingsMode) renderLauncherHub();
  });
}

init();
