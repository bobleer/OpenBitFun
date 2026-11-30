import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  INSTALLER_FOOTER_MAGIC,
  INSTALLER_FOOTER_SIZE,
  assembleWindowsInstaller,
  buildInstallerMetadata,
  installerStubCargoArgs,
  windowsInstallerFilename,
} from "./windows-installer.mjs";
import { classifyDesktopReleaseAsset } from "./desktop-release-assets.mjs";

test("windowsInstallerFilename matches NSH Windows naming and never collides with Tauri setup rule", () => {
  const name = windowsInstallerFilename({
    appName: "OpenBitFun",
    version: "2.0.0",
    arch: "x64",
  });
  assert.equal(name, "OpenBitFun-nsh_2.0.0_x64-windows-installer.exe");
  assert.notEqual(classifyDesktopReleaseAsset(name).kind, "tauri-updater");
});

test("installerStubCargoArgs builds openbitfun-windows-installer with profile and optional target", () => {
  assert.deepEqual(
    installerStubCargoArgs({ profile: "release", target: "x86_64-pc-windows-msvc" }),
    [
      "build",
      "-p",
      "openbitfun-windows-installer",
      "--bin",
      "openbitfun-windows-installer",
      "--profile",
      "release",
      "--target",
      "x86_64-pc-windows-msvc",
    ],
  );
  assert.deepEqual(installerStubCargoArgs({ profile: "dev" }), [
    "build",
    "-p",
    "openbitfun-windows-installer",
    "--bin",
    "openbitfun-windows-installer",
  ]);
});

test("assembleWindowsInstaller writes exact [stub][archive][metadata][footer] layout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "obf-win-installer-"));
  try {
    const stubPath = join(dir, "stub.exe");
    const archivePath = join(dir, "payload.zip");
    const outputPath = join(dir, "out", "OpenBitFun-installer.exe");
    const stubData = Buffer.from("MZ-FAKE-STUB-BYTES");
    const archiveData = Buffer.from("PK\x03\x04FAKE-ZIP-PAYLOAD");
    writeFileSync(stubPath, stubData);
    writeFileSync(archivePath, archiveData);

    const metadata = buildInstallerMetadata({
      identity: {
        displayName: "OpenBitFun",
        fileStem: "OpenBitFun",
        bundleId: "com.openbitfun.desktop",
      },
      version: "2.0.0",
      executable: "openbitfun-desktop.exe",
      stripTopDir: "OpenBitFun",
    });

    const result = await assembleWindowsInstaller({
      stubPath,
      archivePath,
      outputPath,
      metadata,
    });

    const bytes = readFileSync(outputPath);
    assert.equal(bytes.length, result.totalBytes);
    assert.deepEqual(bytes.subarray(0, stubData.length), stubData);
    assert.deepEqual(
      bytes.subarray(stubData.length, stubData.length + archiveData.length),
      archiveData,
    );

    const footer = bytes.subarray(bytes.length - INSTALLER_FOOTER_SIZE);
    assert.equal(Number(footer.readBigUInt64LE(0)), stubData.length);
    assert.equal(Number(footer.readBigUInt64LE(8)), archiveData.length);
    const metaLen = Number(footer.readBigUInt64LE(16));
    assert.deepEqual(footer.subarray(24, 32), INSTALLER_FOOTER_MAGIC);

    const metaSlice = bytes.subarray(
      stubData.length + archiveData.length,
      stubData.length + archiveData.length + metaLen,
    );
    assert.deepEqual(JSON.parse(metaSlice.toString("utf8")), metadata);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
