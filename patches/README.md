# Dependency patches

## xterm 6.1.0-beta.141: respect hidden rendering

`@xterm__xterm@6.1.0-beta.141.patch` backports the render-pause routing from
[xterm PR #6283](https://github.com/xtermjs/xterm.js/pull/6283), reviewed at
`c279844f2a8cfcff9dd3466805d354b634c56223`.

The pinned release's DOM renderer redraws rows directly for selection, blur and
focus changes. This bypasses RenderService's visibility and synchronized-output
gates after an inactive OpenBitFun terminal releases its WebGL renderer. The
patch routes those row redraws through the existing renderer event, checks
visibility again when a queued frame runs, and clears the selection replay flag
before replaying it. Parsing, buffer retention, selection state and overlays,
focus classes, cursor behavior and PTY lifetime retain their existing owners.
Visible DOM row redraws are scheduled through RenderService, as WebGL redraws
already are; this changes scheduling and requires native interaction coverage.

This is not an xterm version upgrade. It does not include the newer upstream
selection-range algorithm from `5c2b19f2c89eef1fb9743746f093bf93264762a2`.
The beta release requires a named `_onRequestRedraw` emitter for the backport;
its prior anonymous emitter already exposed the same public event.

Reproduction uses the npm release's source commit
`8f9045ed882aa663a63935e216501f43d757188d`:

1. Check out that commit in a separate upstream directory and run
   `npm ci --ignore-scripts` with its package lock, including esbuild 0.25.12.
2. Use `src/common/Version.ts` from the published beta package. This is the
   only source difference between that checkout and the published sources.
3. Run `npm run package` before applying changes. Both `lib/xterm.js` and
   `lib/xterm.mjs`, plus both source maps, must match the unpatched npm package
   byte for byte. This control was verified when creating this patch.
4. Apply the two TypeScript source diffs from this patch and run
   `npm run package` again. Remove the trailing `sourceMappingURL` comment from
   the generated UMD bundle (`lib/xterm.js`). Its updated map would exceed the
   repository's 5 MiB limit for the patch, and the original map has stale offsets.
   Keep the generated ESM bundle and its updated map together.
5. Use `pnpm patch @xterm/xterm@6.1.0-beta.141 --edit-dir <staging-directory>`.
   Copy the two changed sources, both bundles, and the ESM map to staging,
   then use `pnpm patch-commit <staging-directory>`. Preserve the workspace's
   existing patch entries. Never modify the shared pnpm store directly.

Both package entry points carry the same source change. The Web UI consumes the
ESM entry point, which retains source-map support.

Run `node --test tests/e2e/scripts/xterm-render-pause.test.mjs` against the
installed package. It checks the actual RenderService source with controlled
frames and observers, including selection replay and synchronized output. It
does not establish actual DOM rendering, OS input or performance. Native
selection and heavy-output verification are documented in
[`tests/e2e/AGENTS.md`](../tests/e2e/AGENTS.md); results and outstanding work are
tracked in the [workload report](../docs/performance/06-workload-residency-baseline-2026-11-05.md).

## NSH 0.7.2 platform animation settings

OpenBitFun plays its authored transitions on every platform. NSH also controls
native navigation, layout and widget animations below the shared UI. The
platform patches remove system motion queries there. Android samples keyframes
on the display clock so the system animator duration scale cannot change their
timing. The mobile app’s tracked Android `classes.dex` is regenerated from
these sources by the Android packaging command. Linux enables GTK animations
for the application.

The desktop, mobile and web build scripts use `scripts/nsh-motion-runtime.mjs`
to stage patched copies under `target/nsh-runtime`. The Rust crate archives
are checked against the pinned release checksums. HarmonyOS uses the commit in
the mobile app's `nsh.lock`. Update these patches together with the NSH pin.

Run `pnpm run nsh-ui:dev` for web hot reload. To verify the release bundle,
run `pnpm run desktop-nsh:web` followed by `node scripts/test-nsh-web-motion.mjs`.

## NSH 0.7.2 streaming Markdown tables

`nsh-0.7.2/streaming-table.patch` lets the Rust `TextView` reuse completed
Markdown rows and their mounted cells as a reply grows. The patch applies to
the published `nsh-base` crate. Desktop and mobile builds select that crate
through Cargo. The browser build links the same code into its WebAssembly
runtime and includes the patch in the bundle fingerprint.

The first web build for each patch revision and runtime variant needs the Rust
`wasm32-unknown-unknown` target and LLVM clang with WebAssembly support.
Set `CC_wasm32_unknown_unknown` if clang is outside the tool search paths.
Subsequent builds reuse the staged runtime in `target/nsh-runtime`.


`nsh-0.7.2/history-list.patch` adds the opt-in `deferListItems` prop to the same
crate. FlowChat enables it for settled replies. A long list of text paragraphs
mounts its styled items in runs as the reader approaches them. Each unvisited
run supplies its complete selectable text. The original Markdown remains the
source for copying, numbering and search.
