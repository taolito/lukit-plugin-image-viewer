import {
  createLukitClient,
  type LukitClient,
  type ThemeInfo,
} from "@taolito/lukit-plugin-sdk";
import {
  DEFAULT_SETTINGS,
  SUPPORTED_IMAGE_EXTENSIONS,
  type MediaFileItem,
  type RecentFileEntry,
  type SortField,
  type SortOrder,
  type ViewerSettings,
} from "./types";

let cachedClient: LukitClient | null = null;

export function getLukit(opts?: { bindEscapeKey?: boolean }): LukitClient {
  if (!cachedClient) {
    cachedClient = createLukitClient({
      defaultTimeoutMs: 60_000,
      bindEscapeKey: opts?.bindEscapeKey ?? false,
    });
  }
  return cachedClient;
}

export function getSelfLabel(lukit: LukitClient): string | undefined {
  return lukit.getWindowContext().label || undefined;
}

export function applyThemeInfo(theme: Partial<ThemeInfo>): void {
  const resolved = theme.resolvedTheme === "light" || theme.theme === "light" ? "light" : "dark";
  const material = theme.material === "acrylic" ? "acrylic" : "mica";
  document.documentElement.setAttribute("data-resolved-theme", resolved);
  document.documentElement.setAttribute("data-material", material);
  if (typeof theme.accent === "string" && theme.accent.startsWith("#")) {
    document.documentElement.style.setProperty("--accent", theme.accent);
  }
}

export function isInsideLukitHost(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as { __lukitNativeInvoke?: unknown };
  return window.parent !== window || typeof w.__lukitNativeInvoke === "function";
}

export function bindThemeSync(lukit: LukitClient): () => void {
  const initialWin = window as unknown as { __LUKIT_THEME__?: Partial<ThemeInfo> };
  if (initialWin.__LUKIT_THEME__) {
    applyThemeInfo(initialWin.__LUKIT_THEME__);
  }
  if (isInsideLukitHost()) {
    void lukit.theme
      .get()
      .then((info) => applyThemeInfo(info))
      .catch(() => {});
  }
  return lukit.onThemeChange((info) => applyThemeInfo(info));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export async function loadSettings(lukit: LukitClient): Promise<ViewerSettings> {
  if (!isInsideLukitHost()) return { ...DEFAULT_SETTINGS };
  try {
    const data = await lukit.fs.read();
    const raw = isRecord(data?.settings) ? data.settings : {};
    return { ...DEFAULT_SETTINGS, ...(raw as Partial<ViewerSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(
  lukit: LukitClient,
  patch: Partial<ViewerSettings>
): Promise<ViewerSettings> {
  const current = await loadSettings(lukit);
  const next: ViewerSettings = { ...current, ...patch };
  if (!isInsideLukitHost()) return next;
  try {
    const existing = await lukit.fs.read().catch(() => ({}));
    await lukit.fs.write({ ...(isRecord(existing) ? existing : {}), settings: next });
  } catch {
    // ignore in preview
  }
  return next;
}

export async function loadRecentFiles(lukit: LukitClient): Promise<RecentFileEntry[]> {
  if (!isInsideLukitHost()) return [];
  try {
    const data = await lukit.fs.read();
    const list = data?.recentFiles;
    if (!Array.isArray(list)) return [];
    return list
      .filter((item): item is RecentFileEntry => {
        if (!isRecord(item)) return false;
        return typeof item.path === "string" && typeof item.name === "string";
      })
      .slice(0, 16);
  } catch {
    return [];
  }
}

export async function pushRecentFile(
  lukit: LukitClient,
  entry: Omit<RecentFileEntry, "openedAt">
): Promise<void> {
  if (!entry.path || entry.path.startsWith("clipboard://")) return;
  try {
    const existing = await lukit.fs.read().catch(() => ({}));
    const prev = await loadRecentFiles(lukit);
    const filtered = prev.filter((r) => r.path.toLowerCase() !== entry.path.toLowerCase());
    const next: RecentFileEntry[] = [
      { ...entry, openedAt: Date.now() },
      ...filtered,
    ].slice(0, 16);
    await lukit.fs.write({ ...(isRecord(existing) ? existing : {}), recentFiles: next });
  } catch {
    // ignore
  }
}

export async function clearRecentFiles(lukit: LukitClient): Promise<void> {
  try {
    const existing = await lukit.fs.read().catch(() => ({}));
    await lukit.fs.write({ ...(isRecord(existing) ? existing : {}), recentFiles: [] });
  } catch {
    // ignore
  }
}

export function extractExt(filePath: string): string {
  const clean = filePath.split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function extractName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

export function extractDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx > 0 ? filePath.slice(0, idx) : "";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return u === 0 ? `${Math.round(v)} B` : `${v.toFixed(v >= 100 ? 0 : 1)} ${units[u]}`;
}

export function escHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Normalized file open dialog that handles Lukit v0.2.58 media_fs response
 * `{ cancelled, files: [{ path, name, ext, dir, fileUrl, thumbUrl }] }`
 * as well as legacy single-file `{ canceled, path }` shapes.
 */
export async function pickImageFiles(
  lukit: LukitClient,
  multiple = true
): Promise<MediaFileItem[]> {
  const raw: unknown = await lukit.invoke(
    "dialog.openFile",
    {
      title: "打开图片",
      multiple,
      grantSiblingScope: true,
      thumbWidth: 256,
      filters: [
        {
          name: "所有支持的图片",
          extensions: [...SUPPORTED_IMAGE_EXTENSIONS],
        },
        {
          name: "常见图片 (PNG/JPG/WebP/GIF/AVIF/SVG)",
          extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "svg", "avif"],
        },
        {
          name: "专业 / 扩展格式 (PSD/RAW/HEIC/TIFF/TGA/QOI/HDR)",
          extensions: [
            "psd",
            "tga",
            "qoi",
            "hdr",
            "pnm",
            "ppm",
            "pgm",
            "pbm",
            "heic",
            "heif",
            "tif",
            "tiff",
            "dng",
            "cr2",
            "nef",
            "arw",
            "raf",
            "orf",
            "rw2",
          ],
        },
      ],
    } as Parameters<typeof lukit.dialog.openFile>[0]
  );

  if (!isRecord(raw)) return [];
  if (raw.cancelled === true || raw.canceled === true) return [];

  if (Array.isArray(raw.files)) {
    const out: MediaFileItem[] = [];
    for (const item of raw.files) {
      if (!isRecord(item) || typeof item.path !== "string") continue;
      out.push({
        path: item.path,
        name: typeof item.name === "string" ? item.name : extractName(item.path),
        ext: typeof item.ext === "string" ? item.ext.toLowerCase() : extractExt(item.path),
        dir: typeof item.dir === "string" ? item.dir : extractDir(item.path),
        size: 0,
        modifiedAtMs: 0,
        fileUrl: typeof item.fileUrl === "string" ? item.fileUrl : "",
        thumbUrl: typeof item.thumbUrl === "string" ? item.thumbUrl : null,
      });
    }
    return out;
  }

  if (typeof raw.path === "string" && raw.path) {
    const urls = await lukit.media.getUrls(raw.path, 256).catch(() => null);
    return [
      {
        path: raw.path,
        name: typeof raw.name === "string" ? raw.name : extractName(raw.path),
        ext: extractExt(raw.path),
        dir: extractDir(raw.path),
        size: typeof raw.size === "number" ? raw.size : 0,
        modifiedAtMs: 0,
        fileUrl: urls?.fileUrl ?? "",
        thumbUrl: urls?.thumbUrl ?? null,
      },
    ];
  }

  return [];
}

/**
 * Enumerate sibling images in a directory via Lukit v0.2.58 `fs.listDir`,
 * passing `sortOrder` directly matching the Rust gateway implementation.
 */
export async function listDirectoryImages(
  lukit: LukitClient,
  dirPath: string,
  sortBy: SortField,
  sortOrder: SortOrder,
  thumbWidth = 220
): Promise<MediaFileItem[]> {
  const payload = {
    dirPath,
    extensions: [...SUPPORTED_IMAGE_EXTENSIONS],
    sortBy,
    sortOrder,
    descending: sortOrder === "desc",
    includeUrls: true,
    includeThumbs: true,
    thumbWidth,
  };
  const res: unknown = await lukit.invoke(
    "fs.listDir",
    payload as unknown as Parameters<typeof lukit.fs.listDir>[0]
  );
  if (!isRecord(res) || !Array.isArray(res.items)) return [];
  const dir = typeof res.dir === "string" ? res.dir : dirPath;
  const out: MediaFileItem[] = [];
  for (const raw of res.items) {
    if (!isRecord(raw) || typeof raw.path !== "string") continue;
    out.push({
      path: raw.path,
      name: typeof raw.name === "string" ? raw.name : extractName(raw.path),
      ext: typeof raw.ext === "string" ? raw.ext.toLowerCase() : extractExt(raw.path),
      dir,
      size: typeof raw.size === "number" ? raw.size : 0,
      modifiedAtMs: typeof raw.modifiedAtMs === "number" ? raw.modifiedAtMs : 0,
      fileUrl: typeof raw.fileUrl === "string" ? raw.fileUrl : "",
      thumbUrl: typeof raw.thumbUrl === "string" ? raw.thumbUrl : null,
    });
  }
  return out;
}

export async function openViewerWindow(
  lukit: LukitClient,
  params: Record<string, unknown>,
  settings?: ViewerSettings
): Promise<void> {
  const s = settings ?? (await loadSettings(lukit));
  await lukit.window.open({
    pageId: "viewer",
    mode: "custom",
    entry: "viewer.html",
    widthPercent: 82,
    heightPercent: 86,
    anchor: "center",
    decorations: false,
    resizable: true,
    transparent: false,
    alwaysOnTop: s.alwaysOnTopOnStartup,
    hideOnBlur: !s.autoPinWindow,
    hideMainWindow: true,
    skipTaskbar: true,
    reusable: true,
    focus: true,
    performanceProfile: "high",
    params,
  });
}
