#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CRATE_DIR = path.join(ROOT_DIR, "crates", "tailremote-wasm");
const CRATE_MANIFEST = path.join(CRATE_DIR, "Cargo.toml");
const OUT_DIR = path.join(ROOT_DIR, "web", "pkg");

function ensureCargoOnPath() {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const cargoBin = path.join(home, ".cargo", "bin");
  const sep = process.platform === "win32" ? ";" : ":";
  const currentPath = process.env.PATH || "";
  const parts = currentPath.split(sep).filter(Boolean);
  if (fs.existsSync(cargoBin) && !parts.includes(cargoBin)) {
    process.env.PATH = `${cargoBin}${sep}${currentPath}`;
  }
}

function commandExists(cmd) {
  const probe = spawnSync(cmd, ["--version"], {
    stdio: "pipe",
    shell: false,
    env: process.env,
  });
  return probe.status === 0;
}

function runChecked(cmd, args, cwd = ROOT_DIR) {
  console.log(`[build_wasm] > ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: false,
    env: process.env,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function main() {
  ensureCargoOnPath();
  if (process.platform === "win32" && !process.env.CARGO_BUILD_JOBS) {
    process.env.CARGO_BUILD_JOBS = "2";
  }

  if (!fs.existsSync(CRATE_MANIFEST)) {
    console.error(`[build_wasm] Missing crate manifest: ${CRATE_MANIFEST}`);
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (commandExists("wasm-pack")) {
    runChecked("wasm-pack", [
      "build",
      CRATE_DIR,
      "--target",
      "web",
      "--out-dir",
      OUT_DIR,
      "--out-name",
      "tailremote_wasm",
      "--no-typescript",
    ]);
  } else {
    if (!commandExists("cargo") || !commandExists("wasm-bindgen")) {
      console.error(
        "[build_wasm] Neither wasm-pack nor (cargo + wasm-bindgen) found on PATH."
      );
      process.exit(1);
    }

    runChecked("cargo", [
      "build",
      "--manifest-path",
      CRATE_MANIFEST,
      "--target",
      "wasm32-unknown-unknown",
      "--release",
    ]);

    const wasmFile = path.join(
      ROOT_DIR,
      "target",
      "wasm32-unknown-unknown",
      "release",
      "tailremote_wasm.wasm"
    );

    if (!fs.existsSync(wasmFile)) {
      console.error(`[build_wasm] Expected WASM artifact not found: ${wasmFile}`);
      process.exit(1);
    }

    runChecked("wasm-bindgen", [
      "--target",
      "web",
      "--out-dir",
      OUT_DIR,
      "--out-name",
      "tailremote_wasm",
      "--no-typescript",
      wasmFile,
    ]);
  }

  // Remove wasm-pack's auto-generated .gitignore inside web/pkg so git tracks/excludes cleanly via root .gitignore
  const pkgGitIgnore = path.join(OUT_DIR, ".gitignore");
  if (fs.existsSync(pkgGitIgnore)) {
    fs.unlinkSync(pkgGitIgnore);
  }

  const jsEntry = path.join(OUT_DIR, "tailremote_wasm.js");
  const wasmBinary = path.join(OUT_DIR, "tailremote_wasm_bg.wasm");
  if (!fs.existsSync(jsEntry) || !fs.existsSync(wasmBinary)) {
    console.error(`[build_wasm] Expected outputs missing in ${OUT_DIR}`);
    process.exit(1);
  }

  const sizeKb = (fs.statSync(wasmBinary).size / 1024).toFixed(1);
  console.log(`[build_wasm] Built ${wasmBinary} (${sizeKb} KiB)`);
}

main();
