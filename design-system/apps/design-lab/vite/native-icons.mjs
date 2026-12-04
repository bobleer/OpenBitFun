import path from "node:path";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Icon, canonicalIconNames, iconNames } from "@openbitfun/ui";
import { resolveTokens } from "../../../tooling/token-engine/src/index.mjs";
import { writeNativeAsset } from "./native-asset.mjs";

export async function libraryIconArtwork() {
  const tokens = resolveTokens(JSON.parse(await readFile(new URL("../../../packages/design-tokens/src/system.tokens.json", import.meta.url), "utf8")));
  const strokeWidth = tokens["control.icon.strokeWidth"].value;
  const glyphs = Object.fromEntries([...iconNames].sort().map(name => {
    const markup = renderToStaticMarkup(createElement(Icon, { name, size: "lg" }));
    const source = markup.match(/<svg\b[\s\S]+?<\/svg>/u)?.[0];
    if (source) return [name, source.replaceAll("var(--openbitfun-control-icon-stroke-width)", String(strokeWidth))];
    const mask = markup.match(/url\(&quot;(data:image\/svg\+xml,.*?)&quot;\)/u)?.[1];
    if (!mask) throw new Error(`Missing vector artwork for icon ${name}`);
    return [name, decodeURIComponent(mask.slice(mask.indexOf(",") + 1).replaceAll("&#x27;", "%27").replaceAll("&amp;", "%26"))];
  }));
  return { strokeWidth, glyphs };
}

export async function stageNativeIconNames(output) {
  await writeNativeAsset(path.join(output, "icon-names.json"), JSON.stringify(canonicalIconNames));
}
