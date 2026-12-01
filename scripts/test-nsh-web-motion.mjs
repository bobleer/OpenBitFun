// Exercise the shipped runtime, including its injected CSS and environment signal.
import assert from 'node:assert/strict';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { launchChrome } from './headless-chrome-cdp.mjs';

const bundle = resolve(process.argv[2] ?? join(import.meta.dirname, '../target/desktop-nsh/web/OpenBitFun'));
assert.ok(statSync(join(bundle, 'index.html')).isFile(), 'Build the web bundle with pnpm run desktop-nsh:web');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json' };
const server = createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const file = resolve(bundle, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(bundle + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(res);
});

function readMotion() {
  const durations = Array.from(document.querySelectorAll('.nsh-v'), node => getComputedStyle(node).transitionDuration);
  return {
    durations: [...new Set(durations.filter(value => parseFloat(value) > 0))].sort(),
    reducedClass: !!document.querySelector('.nsh-reduce'),
    queries: window.motionQueries,
  };
}

const browser = await launchChrome();
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.motionQueries = [];
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => {
      if (query.includes('prefers-reduced-motion')) window.motionQueries.push(query);
      return matchMedia(query);
    };
  ` });
  const setMotion = value => page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value }],
  });
  let reference;
  for (const initial of ['no-preference', 'reduce']) {
    await setMotion(initial);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const deadline = Date.now() + 15_000;
    let snapshot;
    do {
      snapshot = await page.evaluate(readMotion);
      if (snapshot.durations.length) break;
      await setTimeout(50);
    } while (Date.now() < deadline);
    assert.ok(snapshot.durations.length, `Expected mounted NSH views with active transitions under ${initial}`);
    reference ??= { durations: snapshot.durations, reducedClass: false, queries: [] };
    assert.deepEqual(snapshot, reference, `Startup with ${initial}`);
    await setMotion(initial === 'reduce' ? 'no-preference' : 'reduce');
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await page.evaluate(readMotion), reference, `Live change from ${initial}`);
  }
  console.log(`Motion preference queries: 0. Transition durations at startup and after live changes: ${reference.durations.join(', ')}`);
} finally {
  server.close();
  await browser.close();
}
