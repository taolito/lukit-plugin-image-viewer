import type { LukitClient } from "@taolito/lukit-plugin-sdk";
import { ICONS } from "./icons";
import {
  bindThemeSync,
  escHtml,
  getLukit,
  isInsideLukitHost,
  loadSettings,
  saveSettings,
} from "./sdk";
import {
  SUPPORTED_IMAGE_EXTENSIONS,
  type CanvasBackground,
  type DefaultZoomMode,
  type ExportFormat,
  type SortField,
  type SortOrder,
  type ViewerSettings,
  type WheelBehavior,
} from "./types";

const SHORTCUT_ITEMS: Array<{
  code: string;
  label: string;
  placeholder: string;
  openMode: "window" | "main";
}> = [
  { code: "viewer", label: "打开图片查看器独立窗口", placeholder: "Alt+Shift+I", openMode: "window" },
  { code: "main", label: "打开快速看图面板", placeholder: "未绑定", openMode: "main" },
];

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

function mapKeyCode(e: KeyboardEvent): string | null {
  const code = e.code || "";
  if (MODIFIER_CODES.has(code)) return null;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (code === "Space") return "Space";
  return null;
}

function renderSwitch(id: string, checked: boolean): string {
  return `
    <label class="win-toggle">
      <span class="win-toggle-label">${checked ? "开" : "关"}</span>
      <button type="button" class="win-switch ${checked ? "is-on" : ""}" data-switch="${id}" aria-pressed="${checked}"></button>
    </label>
  `;
}

export async function mountSettingsView(
  lukit: LukitClient,
  root: HTMLElement,
  onBack?: () => void
): Promise<void> {
  let activeCleanup: (() => void) | null = null;
  let statusBanner = "";

  const stopRecorder = () => {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
  };

  const render = async () => {
    stopRecorder();
    const [settings, assoc, shortcutsRes] = await Promise.all([
      loadSettings(lukit),
      isInsideLukitHost()
        ? lukit.fileAssociations.getStatus().catch(() => ({
            supported: false,
            registered: false,
            progId: "",
            extensions: [] as string[],
          }))
        : Promise.resolve({
            supported: true,
            registered: false,
            progId: "Lukit.FileAssoc.image_viewer",
            extensions: [] as string[],
          }),
      isInsideLukitHost()
        ? lukit.shortcuts.list().catch(() => ({ items: [] }))
        : Promise.resolve({ items: [] }),
    ]);

    const shortcutMap = new Map<string, string>();
    for (const item of shortcutsRes.items) {
      const raw = item as unknown as { featureCode?: string | null; shortcut?: string; hotkey?: string };
      const combo = raw.shortcut || raw.hotkey;
      if (raw.featureCode && combo) {
        shortcutMap.set(raw.featureCode, combo);
      }
    }

    root.innerHTML = `
      <div class="settings-container win-scroll">
        <header class="settings-header">
          <div>
            <h1 class="settings-title">图片查看器设置</h1>
            <p class="settings-subtitle">对标 JPEGView (sylikc) · Rust WASM 实时调色与多格式解码引擎</p>
          </div>
          ${
            onBack
              ? `<button type="button" class="v-pill-btn" data-set-act="back">返回</button>`
              : ""
          }
        </header>

        ${
          statusBanner
            ? `<div class="settings-banner">${escHtml(statusBanner)}</div>`
            : ""
        }

        <section class="settings-section">
          <div class="settings-section-title">系统文件关联（双击图片直开）</div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.link}</span>
              <div>
                <div class="scard-title">注册到系统「打开方式」与默认应用</div>
                <div class="scard-desc">
                  ${
                    assoc.registered
                      ? `已注册（${assoc.extensions.length} 种格式，ProgID: ${escHtml(assoc.progId)}）`
                      : "免 UAC 写入当前用户注册表，注册后可在资源管理器中将 Lukit 图片查看器设为默认看图应用"
                  }
                </div>
              </div>
            </div>
            <div class="scard-actions">
              ${
                assoc.registered
                  ? `<button type="button" class="v-pill-btn v-pill-primary" data-set-act="assoc-default-apps">系统默认应用</button>
                     <button type="button" class="v-pill-btn" data-set-act="assoc-unregister">取消注册</button>`
                  : `<button type="button" class="v-pill-btn v-pill-primary" data-set-act="assoc-register" ${
                      !assoc.supported ? "disabled" : ""
                    }>一键注册关联</button>`
              }
            </div>
          </div>
          <div class="ext-chips">
            ${SUPPORTED_IMAGE_EXTENSIONS.map(
              (ext) => `<span class="ext-chip">.${ext}</span>`
            ).join("")}
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-title">窗口与启动行为（JPEGView INI 习惯）</div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.borderless}</span>
              <div>
                <div class="scard-title">启动时进入极简无边框模式</div>
                <div class="scard-desc">对标 WindowBorderlessOnStartup，隐藏常驻顶栏，鼠标悬停边缘自动唤出 (Shift+F11)</div>
              </div>
            </div>
            ${renderSwitch("borderlessOnStartup", settings.borderlessOnStartup)}
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.pin}</span>
              <div>
                <div class="scard-title">启动时默认窗口置顶</div>
                <div class="scard-desc">对标 WindowAlwaysOnTopOnStartup，适合对照参考图工作 (Shift+F12 / T)</div>
              </div>
            </div>
            ${renderSwitch("alwaysOnTopOnStartup", settings.alwaysOnTopOnStartup)}
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.pin}</span>
              <div>
                <div class="scard-title">打开后自动钉住窗口（不因点击外部而隐藏）</div>
                <div class="scard-desc">关闭后遵循即用即走失焦隐藏；开启后可切换其他软件时保留看图窗</div>
              </div>
            </div>
            ${renderSwitch("autoPinWindow", settings.autoPinWindow)}
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.filmstrip}</span>
              <div>
                <div class="scard-title">默认显示底部缩略图胶片条</div>
                <div class="scard-desc">浏览包含多张图片的目录时显示缩略图导航条 (B)</div>
              </div>
            </div>
            ${renderSwitch("showFilmstripByDefault", settings.showFilmstripByDefault)}
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.info}</span>
              <div>
                <div class="scard-title">默认显示 EXIF / 图像信息 HUD</div>
                <div class="scard-desc">左上角半透明浮层展示相机参数、GPS 坐标与直方图 (I / F12)</div>
              </div>
            </div>
            ${renderSwitch("showInfoHudByDefault", settings.showInfoHudByDefault)}
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-title">渲染、缩放与 JPEGView 默认增强</div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.fitScreen}</span>
              <div>
                <div class="scard-title">默认缩放模式</div>
                <div class="scard-desc">打开或切换图片时的初始适配策略</div>
              </div>
            </div>
            <select class="win-select" data-select="defaultZoomMode">
              <option value="fit" ${settings.defaultZoomMode === "fit" ? "selected" : ""}>适应窗口</option>
              <option value="fill" ${settings.defaultZoomMode === "fill" ? "selected" : ""}>铺满窗口</option>
              <option value="actual" ${settings.defaultZoomMode === "actual" ? "selected" : ""}>100% 原始像素</option>
            </select>
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.zoomIn}</span>
              <div>
                <div class="scard-title">鼠标滚轮默认行为</div>
                <div class="scard-desc">按住 Alt（缩放模式下）或 Ctrl（翻页模式下）可临时反向操作</div>
              </div>
            </div>
            <select class="win-select" data-select="wheelBehavior">
              <option value="zoom" ${settings.wheelBehavior === "zoom" ? "selected" : ""}>光标中心缩放</option>
              <option value="navigate" ${settings.wheelBehavior === "navigate" ? "selected" : ""}>切换上一张 / 下一张</option>
            </select>
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.image}</span>
              <div>
                <div class="scard-title">画布背景风格</div>
                <div class="scard-desc">可在查看器内按 G 键快速轮换</div>
              </div>
            </div>
            <select class="win-select" data-select="background">
              <option value="auto" ${settings.background === "auto" ? "selected" : ""}>跟随 Lukit 主题</option>
              <option value="dark" ${settings.background === "dark" ? "selected" : ""}>深炭灰</option>
              <option value="black" ${settings.background === "black" ? "selected" : ""}>纯黑</option>
              <option value="checker" ${settings.background === "checker" ? "selected" : ""}>透明棋盘格</option>
            </select>
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.wand}</span>
              <div>
                <div class="scard-title">加载图片时自动开启 ACC 校色</div>
                <div class="scard-desc">由 Rust WASM 自动拉伸动态范围并校正偏色 (F5)</div>
              </div>
            </div>
            ${renderSwitch("autoCorrectOnLoad", settings.autoCorrectOnLoad)}
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.sliders}</span>
              <div>
                <div class="scard-title">高质量平滑重采样</div>
                <div class="scard-desc">关闭后放大时使用邻近像素采样，适合检视像素画与 UI 图标 (Q)</div>
              </div>
            </div>
            ${renderSwitch("highQualityResampling", settings.highQualityResampling)}
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-title">目录浏览、幻灯片与导出</div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.folderOpen}</span>
              <div>
                <div class="scard-title">目录默认排序</div>
                <div class="scard-desc">支持与 Windows 资源管理器一致的自然数字排序 (img2 &lt; img10)</div>
              </div>
            </div>
            <div class="scard-actions">
              <select class="win-select" data-select="sortBy">
                <option value="name" ${settings.sortBy === "name" ? "selected" : ""}>按名称（自然序）</option>
                <option value="mtime" ${settings.sortBy === "mtime" ? "selected" : ""}>按修改时间</option>
                <option value="size" ${settings.sortBy === "size" ? "selected" : ""}>按文件大小</option>
                <option value="type" ${settings.sortBy === "type" ? "selected" : ""}>按文件格式</option>
              </select>
              <select class="win-select" data-select="sortOrder">
                <option value="asc" ${settings.sortOrder === "asc" ? "selected" : ""}>升序</option>
                <option value="desc" ${settings.sortOrder === "desc" ? "selected" : ""}>降序</option>
              </select>
            </div>
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.play}</span>
              <div>
                <div class="scard-title">幻灯片播放间隔（秒）</div>
                <div class="scard-desc">按 S 键启停当前目录幻灯片</div>
              </div>
            </div>
            <input type="number" class="win-num" data-number="slideshowIntervalSec" min="1" max="60" value="${settings.slideshowIntervalSec}" />
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.save}</span>
              <div>
                <div class="scard-title">默认导出格式与质量</div>
                <div class="scard-desc">支持 PNG / JPEG / WebP 以及 Rust 内核编码的 BMP / QOI / TGA</div>
              </div>
            </div>
            <div class="scard-actions">
              <select class="win-select" data-select="defaultExportFormat">
                ${(["png", "jpeg", "webp", "bmp", "qoi", "tga"] as ExportFormat[])
                  .map(
                    (f) =>
                      `<option value="${f}" ${settings.defaultExportFormat === f ? "selected" : ""}>${f.toUpperCase()}</option>`
                  )
                  .join("")}
              </select>
              <input type="number" class="win-num" data-number="jpegQuality" min="10" max="100" value="${settings.jpegQuality}" title="JPEG/WebP 质量 (10-100)" />
            </div>
          </div>
          <div class="settings-card">
            <div class="scard-left">
              <span class="scard-icon">${ICONS.trash}</span>
              <div>
                <div class="scard-title">按 Delete 移入回收站前二次确认</div>
                <div class="scard-desc">关闭后像 JPEGView 一样一键移入系统回收站（可随时从回收站恢复）</div>
              </div>
            </div>
            ${renderSwitch("confirmBeforeTrash", settings.confirmBeforeTrash)}
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-title">全局快捷键</div>
          ${SHORTCUT_ITEMS.map((item) => {
            const bound = shortcutMap.get(item.code);
            return `
              <div class="settings-card">
                <div class="scard-left">
                  <span class="scard-icon">${ICONS.keyboard}</span>
                  <div>
                    <div class="scard-title">${escHtml(item.label)}</div>
                    <div class="scard-desc">推荐：${escHtml(item.placeholder)}</div>
                  </div>
                </div>
                <div class="scard-actions">
                  <button type="button" class="v-pill-btn sc-record-btn" data-record-code="${item.code}" data-record-mode="${item.openMode}">
                    ${bound ? `<kbd>${escHtml(bound)}</kbd>` : `点击录制快捷键`}
                  </button>
                  ${
                    bound
                      ? `<button type="button" class="v-icon-btn v-icon-sm" data-unbind-code="${item.code}" title="清除快捷键">${ICONS.close}</button>`
                      : ""
                  }
                </div>
              </div>
            `;
          }).join("")}
        </section>
      </div>
    `;

    // Bind events
    root.querySelectorAll<HTMLButtonElement>("[data-switch]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.dataset.switch as keyof ViewerSettings;
        const nextVal = !btn.classList.contains("is-on");
        await saveSettings(lukit, { [key]: nextVal } as Partial<ViewerSettings>);
        await render();
      });
    });

    root.querySelectorAll<HTMLSelectElement>("[data-select]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const key = sel.dataset.select;
        if (key === "defaultZoomMode") {
          await saveSettings(lukit, { defaultZoomMode: sel.value as DefaultZoomMode });
        } else if (key === "wheelBehavior") {
          await saveSettings(lukit, { wheelBehavior: sel.value as WheelBehavior });
        } else if (key === "background") {
          await saveSettings(lukit, { background: sel.value as CanvasBackground });
        } else if (key === "sortBy") {
          await saveSettings(lukit, { sortBy: sel.value as SortField });
        } else if (key === "sortOrder") {
          await saveSettings(lukit, { sortOrder: sel.value as SortOrder });
        } else if (key === "defaultExportFormat") {
          await saveSettings(lukit, { defaultExportFormat: sel.value as ExportFormat });
        }
      });
    });

    root.querySelectorAll<HTMLInputElement>("[data-number]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        const key = inp.dataset.number;
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        if (key === "slideshowIntervalSec") {
          await saveSettings(lukit, { slideshowIntervalSec: Math.max(1, Math.min(60, Math.round(val))) });
        } else if (key === "jpegQuality") {
          await saveSettings(lukit, { jpegQuality: Math.max(10, Math.min(100, Math.round(val))) });
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-set-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const act = btn.dataset.setAct;
        try {
          if (act === "back" && onBack) {
            stopRecorder();
            onBack();
            return;
          }
          if (act === "assoc-register") {
            const r = await lukit.fileAssociations.register([...SUPPORTED_IMAGE_EXTENSIONS]);
            statusBanner = `已成功注册 ${r.extensions.length} 种图片格式到系统「打开方式」，可点击「系统默认应用」设为默认。`;
            await render();
          } else if (act === "assoc-unregister") {
            await lukit.fileAssociations.unregister();
            statusBanner = "已取消注册系统文件关联。";
            await render();
          } else if (act === "assoc-default-apps") {
            await lukit.fileAssociations.openDefaultApps();
          }
        } catch (err) {
          statusBanner = err instanceof Error ? err.message : String(err);
          await render();
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-unbind-code]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const code = btn.dataset.unbindCode;
        if (!code) return;
        await lukit.shortcuts.unbind({ featureCode: code }).catch(() => {});
        await render();
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-record-code]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopRecorder();
        const code = btn.dataset.recordCode || "";
        const openMode = (btn.dataset.recordMode as "window" | "main") || "window";
        btn.classList.add("is-recording");
        btn.textContent = "请按下组合键 (Esc 取消)…";

        const onKey = async (e: KeyboardEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") {
            stopRecorder();
            await render();
            return;
          }
          const mainKey = mapKeyCode(e);
          if (!mainKey) return;
          const mods: string[] = [];
          if (e.ctrlKey) mods.push("Ctrl");
          if (e.altKey) mods.push("Alt");
          if (e.shiftKey) mods.push("Shift");
          if (e.metaKey) mods.push("Super");
          if (mods.length === 0 && !/^F\d+$/.test(mainKey)) return;
          const combo = [...mods, mainKey].join("+");
          stopRecorder();
          try {
            await lukit.invoke(
              "shortcuts.bind",
              {
                shortcut: combo,
                hotkey: combo,
                featureCode: code,
                openMode,
              } as unknown as Parameters<typeof lukit.shortcuts.bind>[0]
            );
            statusBanner = `已绑定快捷键 ${combo}`;
          } catch (err) {
            statusBanner = err instanceof Error ? err.message : "快捷键绑定失败";
          }
          await render();
        };

        window.addEventListener("keydown", onKey, true);
        activeCleanup = () => window.removeEventListener("keydown", onKey, true);
      });
    });
  };

  await render();
}

// Standalone settings.html bootstrap
if (document.getElementById("settings-root")) {
  const lukit = getLukit({ bindEscapeKey: false });
  bindThemeSync(lukit);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      lukit.escape();
    }
  });
  const root = document.getElementById("settings-root")!;
  void mountSettingsView(lukit, root);
}
