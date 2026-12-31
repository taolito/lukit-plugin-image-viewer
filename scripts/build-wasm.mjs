import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rustDir = resolve(root, "rust-core");
const outDir = resolve(root, "public", "pkg");
const wasmSrc = resolve(
  rustDir,
  "target",
  "wasm32-unknown-unknown",
  "release",
  "image_viewer_core.wasm"
);
const wasmDst = resolve(outDir, "image_viewer_core.wasm");

function resolveCargoBin() {
  const ext = process.platform === "win32" ? ".exe" : "";
  const homeCargo = join(homedir(), ".cargo", "bin", `cargo${ext}`);
  if (existsSync(homeCargo)) {
    return {
      bin: homeCargo,
      extraPath: join(homedir(), ".cargo", "bin"),
    };
  }
  return { bin: "cargo", extraPath: "" };
}

const { bin: cargoBin, extraPath } = resolveCargoBin();
const env = { ...process.env };
if (extraPath) {
  const sep = process.platform === "win32" ? ";" : ":";
  env.PATH = `${extraPath}${sep}${env.PATH ?? ""}`;
}

if (process.argv.includes("--test")) {
  console.log("[rust-core] Running Rust unit tests...");
  execFileSync(cargoBin, ["test"], {
    cwd: rustDir,
    env,
    stdio: "inherit",
  });
  process.exit(0);
}

console.log("[build-wasm] Compiling Rust WASM core (wasm32-unknown-unknown --release)...");
execFileSync(
  cargoBin,
  ["build", "--release", "--target", "wasm32-unknown-unknown"],
  {
    cwd: rustDir,
    env,
    stdio: "inherit",
  }
);

mkdirSync(outDir, { recursive: true });
copyFileSync(wasmSrc, wasmDst);
const bytes = statSync(wasmDst).size;
console.log(`[build-wasm] Built ${wasmDst} (${(bytes / 1024).toFixed(1)} KB)`);
