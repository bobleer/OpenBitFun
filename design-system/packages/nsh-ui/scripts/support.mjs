import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ensureNsh, findMatchingNsh, NSH_VERSION } from "../../../../scripts/ci/install-nsh.mjs";
import { componentRegistry as mainCatalog } from "../../ui/dist/registry.js";

export const root = path.resolve(import.meta.dirname, "..");

export async function verifyCatalog() {
  const source = await readFile(path.join(root, "src/registry.ts"), "utf8");
  const entries = [...source.matchAll(/^  (\w+): ui\.(\w+),$/gm)];
  const names = new Set(entries.map(([, name]) => name));
  const expected = new Set(mainCatalog.map(entry => entry.name));
  const missing = [...expected].filter(name => !names.has(name));
  const extra = [...names].filter(name => !expected.has(name));
  const mismatched = entries.filter(([, name, exported]) => name !== exported).map(([, name]) => name);
  if (missing.length || extra.length || mismatched.length || names.size !== entries.length) {
    throw new Error(`NSH component catalog diverged from @openbitfun/ui. Missing: ${missing.join(", ")}. Extra: ${extra.join(", ")}. Mismatched: ${mismatched.join(", ")}.`);
  }
  if (expected.size !== mainCatalog.length) throw new Error("Duplicate names in the existing design catalog.");
  return mainCatalog.map(({ name, category }) => ({ name, category }));
}

export async function nshBinary() {
  if (!findMatchingNsh()) await ensureNsh();
  const cli = findMatchingNsh();
  if (!cli) throw new Error(`NSH ${NSH_VERSION} is required to validate the component library.`);
  return cli.binary;
}

export function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
