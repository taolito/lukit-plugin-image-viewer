import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(root, "dist");
const releaseDir = resolve(root, "release");
const manifestPath = resolve(distDir, "manifest.json");

if (!existsSync(manifestPath)) {
  console.error("[pack] dist/manifest.json not found. Run `npm run build:all` first.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
const pluginId = manifest.id || "image-viewer";
const version = manifest.version || "0.1.0";

mkdirSync(releaseDir, { recursive: true });
const zipName = `lukit-plugin-${pluginId}-v${version}.zip`;
const zipPath = resolve(releaseDir, zipName);
if (existsSync(zipPath)) rmSync(zipPath);

if (process.platform === "win32") {
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${distDir}\\*' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: "inherit" }
  );
} else {
  execFileSync(
    "python3",
    [
      "-c",
      `import os, zipfile
dist, out = ${JSON.stringify(distDir)}, ${JSON.stringify(zipPath)}
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for r, _, files in os.walk(dist):
        for fn in sorted(files):
            fp = os.path.join(r, fn)
            zf.write(fp, os.path.relpath(fp, dist))`,
    ],
    { stdio: "inherit" }
  );
}

const buf = readFileSync(zipPath);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
const sizeKb = (statSync(zipPath).size / 1024).toFixed(1);
console.log(`[pack] Created release/${zipName} (${sizeKb} KB)`);
console.log(`[pack] SHA-256: ${sha256}`);
