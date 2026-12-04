import { verifyCatalog, nshBinary, run } from "./support.mjs";

await verifyCatalog();
run(process.execPath, ["scripts/prepare-artwork.mjs", "--check"]);
run(await nshBinary(), ["test", "Catalog.test.tsx"]);
