import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyPatch } from './nsh-motion-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SAMPLE_PATCH = [
  '--- a/sample.rs',
  '+++ b/sample.rs',
  '@@ -1,3 +1,4 @@',
  ' fn main() {',
  '-    println!("old");',
  '+    println!("new");',
  '+    println!("extra");',
  ' }',
  '',
].join('\n');

test('applyPatch normalizes CRLF patch files when patching LF sources', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'openbitfun-nsh-patch-'));
  try {
    const stage = path.join(dir, 'stage');
    const target = path.join(stage, 'sample.rs');
    mkdirSync(stage, { recursive: true });
    writeFileSync(target, 'fn main() {\n    println!("old");\n}\n');

    const crlfPatch = path.join(dir, 'change.patch');
    writeFileSync(crlfPatch, SAMPLE_PATCH.replace(/\n/g, '\r\n'));

    applyPatch(stage, crlfPatch);

    const patched = readFileSync(target, 'utf8');
    assert.equal(patched, 'fn main() {\n    println!("new");\n    println!("extra");\n}\n');
    assert.equal(patched.includes('\r'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyPatch reports the failing patch path on mismatch', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'openbitfun-nsh-patch-fail-'));
  try {
    const stage = path.join(dir, 'stage');
    mkdirSync(stage, { recursive: true });
    writeFileSync(path.join(stage, 'sample.rs'), 'fn other() {}\n');

    const patch = path.join(dir, 'mismatch.patch');
    writeFileSync(patch, SAMPLE_PATCH);

    assert.throws(() => applyPatch(stage, patch), (error) => {
      assert.match(String(error?.message), /mismatch\.patch/);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('.gitattributes pins patch files and patches/ assets to LF', () => {
  const checked = [
    'patches/nsh-0.9.0/base.patch',
    'patches/nsh-0.9.0/web.patch',
    'patches/nsh-0.9.0/windows.patch',
    'patches/nsh-0.9.0/FrameAnimator.java',
    'patches/@xterm__xterm@6.1.0-beta.141.patch',
  ];
  const output = execFileSync('git', ['check-attr', 'text', 'eol', '--', ...checked], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  for (const file of checked) {
    assert.match(output, new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: text: set`));
    assert.match(output, new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: eol: lf`));
  }
});
