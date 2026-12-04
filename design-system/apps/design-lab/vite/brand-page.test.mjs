import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { componentRegistry } from "@openbitfun/ui/registry";
import { createServer } from "vite";
import { stageNativeArtwork } from "./native-artwork.mjs";

const lab = fileURLToPath(new URL("..", import.meta.url));

test("brand resources use published names and the real download manifest", async () => {
  const server = await createServer({ root: lab, configFile: false, server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom" });
  try {
    const { brandResources, brandScenes } = await server.ssrLoadModule("/src/brandCatalog.ts");
    const { messages } = await server.ssrLoadModule("/src/i18n/messages.ts");
    const entries = componentRegistry.filter(component => component.category === "brand" && component.name !== "SubagentHatch");
    assert.deepEqual(new Set(brandResources.filter(item => item.name !== "wordmark").map(item => item.name)), new Set(entries.map(item => item.name)));
    for (const locale of ["en-US", "zh-CN", "zh-TW"]) {
      for (const item of brandResources) {
        assert.ok(messages[locale][item.label], `${item.name} has a label in ${locale}`);
        assert.ok(messages[locale][item.description], `${item.name} has usage notes in ${locale}`);
      }
      for (const item of brandScenes) assert.ok(messages[locale][item.label]);
    }
    const appIcon = brandResources.find(item => item.name === "OpenBitFunAppIcon");
    assert.deepEqual(appIcon.downloads.map(item => item.filename), ["openbitfun-app-icon-512.png", "openbitfun-app-icon.ico", "openbitfun-app-icon.icns"]);
  } finally {
    await server.close();
  }
});

test("the NSH brand renderer stages canonical artwork for every authored character", async () => {
  const output = await mkdtemp(path.join(tmpdir(), "openbitfun-lab-artwork-"));
  try {
    await stageNativeArtwork(lab, output);
    const { artworks, egg, logo } = JSON.parse(await readFile(path.join(output, "brand-artwork.json"), "utf8"));
    assert.equal(artworks.length, 20);
    assert.equal(new Set(artworks.map(item => item.id)).size, 20);
    for (const avatar of artworks) {
      assert.deepEqual(avatar.nodes.map(node => node.kind), ["rect", "path", "circle", "g"]);
      assert.ok(avatar.box.every(Number.isFinite));
    }
    assert.equal(egg.nodes[0].attributes["data-hatch-part"], "egg");
    assert.equal(logo.nodes.length, 15);
    assert.deepEqual(await readFile(path.join(output, "lab-icon.png")),
      await readFile(path.resolve(lab, "../../../assets/brand/exports/openbitfun-app-icon-512.png")));
    assert.deepEqual(await readFile(path.join(output, "lab-wordmark.png")),
      await readFile(path.resolve(lab, "../../../png/openbitfun-wordmark.png")));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
