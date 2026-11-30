#!/usr/bin/env node
// Assembles a self-extracting Windows installer `.exe` by concatenating:
//   [stub.exe][payload.zip][metadata JSON][u64 payload_offset][u64 payload_len][u64 meta_len][magic "OBFINST1"]
//
// Matching reader: `src/apps/windows-installer/src/payload.rs`.

import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

export const INSTALLER_FOOTER_MAGIC = Buffer.from("OBFINST1", "ascii");
export const INSTALLER_FOOTER_SIZE = 32;
export const INSTALLER_STUB_BINARY = "openbitfun-windows-installer.exe";

export function windowsInstallerFilename({ appName, version, arch }) {
  return `${appName}-nsh_${version}_${arch}-windows-installer.exe`;
}

export function buildInstallerFooter({ payloadOffset, payloadLen, metaLen }) {
  const footer = Buffer.alloc(INSTALLER_FOOTER_SIZE);
  footer.writeBigUInt64LE(BigInt(payloadOffset), 0);
  footer.writeBigUInt64LE(BigInt(payloadLen), 8);
  footer.writeBigUInt64LE(BigInt(metaLen), 16);
  INSTALLER_FOOTER_MAGIC.copy(footer, 24);
  return footer;
}

export function buildInstallerMetadata({
  identity,
  version,
  executable,
  stripTopDir,
}) {
  const displayName = identity?.displayName || "OpenBitFun";
  const publisher = identity?.publisher || `${displayName} Team`;
  const bundleId = identity?.bundleId || "com.openbitfun.desktop";
  const installDirName = identity?.fileStem || displayName;
  return {
    displayName,
    version,
    publisher,
    bundleId,
    executable,
    installDirName,
    iconRelativePath: "nsh\\icon.ico",
    stripTopDir: stripTopDir ?? installDirName,
  };
}

export function installerStubCargoArgs({ profile = "release", target } = {}) {
  const targetArgs = target ? ["--target", target] : [];
  const profileArgs = profile && profile !== "dev" ? ["--profile", profile] : [];
  return [
    "build",
    "-p",
    "openbitfun-windows-installer",
    "--bin",
    "openbitfun-windows-installer",
    ...profileArgs,
    ...targetArgs,
  ];
}

export function installerStubPath(cargoOutDir) {
  return join(cargoOutDir, INSTALLER_STUB_BINARY);
}

/**
 * Streams `[stub][archive][metadata][footer]` into `outputPath` atomically so
 * large desktop zip archives (~150 MiB) do not double-buffer in JS memory.
 */
export async function assembleWindowsInstaller({
  stubPath,
  archivePath,
  outputPath,
  metadata,
}) {
  if (!existsSync(stubPath)) {
    throw new Error(`Windows installer stub not found: ${stubPath}`);
  }
  if (!existsSync(archivePath)) {
    throw new Error(`Windows payload archive not found: ${archivePath}`);
  }

  const stubStat = statSync(stubPath);
  const archiveStat = statSync(archivePath);
  const metaBuf = Buffer.from(JSON.stringify(metadata), "utf8");
  const footer = buildInstallerFooter({
    payloadOffset: stubStat.size,
    payloadLen: archiveStat.size,
    metaLen: metaBuf.length,
  });

  mkdirSync(dirname(outputPath), { recursive: true });
  const tmpPath = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
  const out = createWriteStream(tmpPath);

  try {
    await pipeline(createReadStream(stubPath), out, { end: false });
    await pipeline(createReadStream(archivePath), out, { end: false });
    await new Promise((resolve, reject) => {
      out.once("error", reject);
      out.write(metaBuf, (err) => {
        if (err) return reject(err);
        out.end(footer, (endErr) => (endErr ? reject(endErr) : resolve()));
      });
    });
    rmSync(outputPath, { force: true });
    renameSync(tmpPath, outputPath);
  } catch (error) {
    out.destroy();
    rmSync(tmpPath, { force: true });
    throw error;
  }

  return {
    outputPath,
    stubBytes: stubStat.size,
    payloadBytes: archiveStat.size,
    metadataBytes: metaBuf.length,
    totalBytes: stubStat.size + archiveStat.size + metaBuf.length + footer.length,
  };
}
