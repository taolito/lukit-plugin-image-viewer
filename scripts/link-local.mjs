import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(root, "dist");
const manifestPath = resolve(distDir, "manifest.json");

if (!existsSync(manifestPath)) {
  console.error("[link] dist/manifest.json not found. Run `npm run build:all` first.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
const pluginId = manifest.id || "image-viewer";
const lukitHome = process.env.LUKIT_HOME || join(homedir(), ".lukit");
const targetDir = join(lukitHome, "plugins", pluginId);

const PRESERVE = new Set([
  "data.json",
  "sync-data.json",
  "secrets.vault.json",
  "authorized-dirs.json",
  "blobs",
]);

mkdirSync(targetDir, { recursive: true });
for (const entry of readdirSync(targetDir)) {
  if (PRESERVE.has(entry)) continue;
  rmSync(join(targetDir, entry), { recursive: true, force: true });
}

for (const entry of readdirSync(distDir)) {
  cpSync(join(distDir, entry), join(targetDir, entry), { recursive: true });
}

const regPath = join(lukitHome, "community-plugins.json");
let enabled = [];
if (existsSync(regPath)) {
  try {
    const parsed = JSON.parse(readFileSync(regPath, "utf-8"));
    if (Array.isArray(parsed)) {
      enabled = parsed.filter((v) => typeof v === "string");
    }
  } catch {
    enabled = [];
  }
}
if (!enabled.includes(pluginId)) {
  enabled.push(pluginId);
  writeFileSync(regPath, JSON.stringify(enabled, null, 2) + "\n", "utf-8");
  console.log(`[link] Registered "${pluginId}" in ${regPath}`);
}

console.log(`[link] Synced dist/ -> ${targetDir}`);
