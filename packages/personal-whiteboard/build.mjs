// Bundle the patched SDK, Mermaid parser and their fonts into the offline MiniApp.
import { build } from 'esbuild';
import * as sass from 'sass';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { packBuiltinRuntime } from './builtinRuntime.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const builtin = resolve(root, '../../src/crates/contracts/product-domains/src/miniapp/builtin/assets/mind-map');
// Keep the compiled document under the standalone MiniApp shell's 16 MiB IPC
// frame. Ship all SDK faces for basic Han, punctuation and Kana. The browser
// supplies fallback glyphs for Hangul and the rare CJK Extension A block.
function embeddedFontSource(path) {
  let source = readFileSync(path, 'utf8');
  const xiaolai = new Set(Array.from(source.matchAll(/var (\w+)="\.\/fonts\/Xiaolai\//g), match => match[1]));
  const removed = new Set();
  source = source.replace(/\{uri:(\w+),descriptors:\{unicodeRange:"([^"]+)"\}\},?/g, (definition, id, range) => {
    if (!xiaolai.has(id)) return definition;
    const first = parseInt(range.slice(2), 16);
    if ((first >= 0xac00 && first <= 0xd7ff) || (first >= 0x3400 && first < 0x4e00)) {
      removed.add(id); return '';
    }
    return definition;
  });
  for (const id of removed) source = source.replace(new RegExp('var ' + id + '="[^"]+";'), '');
  // Embedded font URLs also need to work for SVG export under the offline CSP.
  return source.replace('fetchFont(t){', 'fetchFont(t){if(typeof t==="string" && t.startsWith("data:font/woff2;base64,"))return Promise.resolve(Uint8Array.from(atob(t.split(",")[1]),c=>c.charCodeAt(0)).buffer);')
    .replace(/"(\.\/fonts\/[^"]+\.woff2)"/g, (_, font) =>
      JSON.stringify('data:font/woff2;base64,' + readFileSync(resolve(dirname(path), font)).toString('base64')));
}
const session = process.argv.includes('--session');
// The pinned SDK has no prop for the five canvas quick picks. Substitute only
// that tuple in the session bundle so native selection, undo and custom colors
// all continue to use the SDK's canvas action.
const sdkPaperPicks = /\[\w+\.white,"#f8f9fa","#f5faff","#fffce8","#fdf8f6"\]/;
const sessionPaperPicks = ['#ffffff', '#ffdfad', '#bfe8ce', '#bcdcf8', '#29364a'];
let paperPicksApplied = false;
const result = await build({
  absWorkingDir: root, entryPoints: [session ? 'src/sessionEntry.ts' : 'src/entry.ts'], bundle: true, minify: true, write: false,
  legalComments: 'inline', format: 'iife', outdir: 'out', jsx: 'automatic', target: ['safari16.4', 'chrome109'],
  conditions: ['production'], define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': 'undefined' },
  alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')) },
  loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
  plugins: [{
    name: 'whiteboard-assets',
    setup(plugin) {
      plugin.onLoad({ filter: /\.scss$/ }, ({ path }) => ({ contents: sass.compile(path).css, loader: 'css', resolveDir: dirname(path) }));
      if (session) {
        // Reuse the SDK's dark UI styles, including portalled dialogs, independently
        // of the scene theme used by its canvas, text editor and image renderer.
        plugin.onLoad({ filter: /excalidraw[\\/]dist[\\/]prod[\\/]index\.css$/ }, ({ path }) => ({
          contents: readFileSync(path, 'utf8').replaceAll('.excalidraw.theme--dark', '.excalidraw:is(.theme--dark, [data-whiteboard-chrome="dark"] *)'),
          loader: 'css', resolveDir: dirname(path),
        }));
      }
      plugin.onLoad({ filter: /excalidraw[\\/]dist[\\/]prod[\\/]chunk-[^\\/]*\.js$/ }, ({ path }) => {
        let contents = embeddedFontSource(path);
        if (session && sdkPaperPicks.test(contents)) {
          contents = contents.replace(sdkPaperPicks, JSON.stringify(sessionPaperPicks));
          paperPicksApplied = true;
        }
        return { contents, loader: 'js', resolveDir: dirname(path) };
      });
    },
  }],
});
if (session && !paperPicksApplied) throw new Error('Excalidraw canvas background presets were not found');
const js = result.outputFiles.find(f => f.path.endsWith('.js')).text;
const css = result.outputFiles.find(f => f.path.endsWith('.css')).text;
// Cargo restores the archived SDK fonts before embedding the standalone MiniApp.
const dir = session ? resolve(root, '../../src/nsh-ui/assets/vendor') : builtin;
const target = resolve(dir, session ? 'session-whiteboard.js' : 'ui.runtime.pack');
const content = session
  ? '(()=>{const style=document.createElement("style");style.textContent=' + JSON.stringify(css) + ';document.head.append(style);})();\n' + js
  : packBuiltinRuntime(readFileSync(resolve(builtin, 'dist/ui.bundle.js'), 'utf8'), css, js);
if (!existsSync(target) || readFileSync(target, 'utf8') !== content) {
  if (process.argv.includes('--check')) process.exit(3);
  mkdirSync(dir, {recursive:true});
  writeFileSync(target,content);
}
