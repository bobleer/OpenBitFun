// NSH 0.8.1 consults the OS again below TSX (including style and layout
// transitions). Apply the product policy at its platform input. Stage immutable
// copies per patch digest so Cargo, other apps and concurrent builds stay isolated.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMatchingNsh, NSH_VERSION } from './ci/install-nsh.mjs';

const root = path.resolve(import.meta.dirname, '..');
const version = NSH_VERSION.slice(1);
const patches = path.join(root, 'patches', `nsh-${version}`);
const cache = path.join(root, 'target', 'nsh-runtime', version);
const checksum = {
  core: 'ad4d1b16bf80a42175276b5e918fe38babab810f735cad7b72a7253d9d7515b3',
  base: 'c1b3a7027e64e2c3eb90011eac9ba2a5153612fc94ce708a82b3dbcd4d341e92',
  web: 'e7a90f51c5bccabe32175b4b331db1363a9a7a0083ce3ee5b7019f6831d73556',
  macos: '221e379a14774a9729ae5fb7488e91888d985d7a5eda9fa7441d904544df4284',
  windows: '76fed6ee6b77aa72449c53a35898278e17a16a913e012b045fee2fcd3c259b87',
  linux: '2ffa1e7308ee43e8c9fc56c7b9b4791c6131d7daba055d6b28fbfb9e43b0ecdb',
  ios: 'cee27dbdb28626ba9ec1b7509361ad990c0644e81cbd82a49de2bc820f832675',
  android: 'dc90e23e10811585b36e438df51260cd1ffe7190bb2962bd56884c83bf9fb967',
};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function prepare(name, inputs, build) {
  const hash = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)));
  for (const input of inputs) hash.update(readFileSync(input));
  const dest = path.join(cache, `${name}-${hash.digest('hex').slice(0, 20)}`);
  if (!existsSync(dest)) {
    mkdirSync(cache, { recursive: true });
    const stage = mkdtempSync(path.join(cache, `.${name}-`));
    try {
      build(stage);
      try { renameSync(stage, dest); }
      catch (error) { if (!existsSync(dest)) throw error; }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  return dest;
}

async function prepareAsync(name, inputs, build) {
  const hash = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)));
  for (const input of inputs) hash.update(readFileSync(input));
  const dest = path.join(cache, `${name}-${hash.digest('hex').slice(0, 20)}`);
  if (!existsSync(dest)) {
    mkdirSync(cache, { recursive: true });
    const stage = mkdtempSync(path.join(cache, `.${name}-`));
    try {
      await build(stage);
      try { renameSync(stage, dest); }
      catch (error) { if (!existsSync(dest)) throw error; }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  return dest;
}

function run(tool, args, cwd, env = process.env) {
  execFileSync(tool, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
}

function runAsync(tool, args, cwd, env = process.env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(tool, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${tool} ${args.join(' ')} failed (status ${code ?? signal ?? 'unknown'})`));
    });
  });
}

export function applyPatch(stage, patch) {
  // Normalize CRLF so Windows checkouts materialized before `.gitattributes`
  // pinned LF still apply cleanly onto LF crate tarballs and runtime files.
  const input = readFileSync(patch, 'utf8').replace(/\r\n/g, '\n');
  try {
    execFileSync('git', ['apply', '--no-index', '--whitespace=nowarn', '-'], {
      cwd: stage,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(stage) },
      input,
      windowsHide: true,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
  } catch (error) {
    throw new Error(
      `Failed to apply patch ${patch}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

const textViewPatch = path.join(patches, 'literal-tilde.patch');
const linkHintPatch = path.join(patches, 'file-link-hint.patch');

function crateSource(crate, digest, sourcePatches, env) {
  return prepare(crate, sourcePatches, stage => {
    const filename = `${crate}-${version}.crate`;
    const registry = path.join(env.CARGO_HOME || path.join(homedir(), '.cargo'), 'registry', 'cache');
    const local = existsSync(registry) && readdirSync(registry)
      .map(index => path.join(registry, index, filename)).find(file => existsSync(file));
    const archive = local || path.join(stage, filename);
    if (!local) run('curl', ['--fail', '--location', '--retry', '3', '--output', archive,
      `https://static.crates.io/crates/${crate}/${filename}`], stage, env);
    if (sha256(readFileSync(archive)) !== digest) throw new Error(`Checksum mismatch for ${filename}`);
    run('tar', ['-xf', archive, '--strip-components', '1'], stage, env);
    if (!local) rmSync(archive);
    for (const patch of sourcePatches) applyPatch(stage, patch);
    // The Web crate is built as a standalone manifest below OpenBitFun's workspace.
    if (crate === 'nsh-platform-web') appendFileSync(path.join(stage, 'Cargo.toml'), '\n[workspace]\n');
  });
}

export function platformSource(platform, env = process.env) {
  return crateSource(`nsh-platform-${platform}`, checksum[platform], [path.join(patches, platform + '.patch')], env);
}

export function baseSource(env = process.env) {
  return crateSource('nsh-base', checksum.base, [textViewPatch], env);
}

export function sharedSources(env = process.env) {
  return [
    baseSource(env),
    crateSource('nsh-core', checksum.core, [linkHintPatch], env),
  ];
}

function pinnedNsh(env) {
  const nsh = findMatchingNsh({ env });
  if (!nsh) throw new Error(`OpenBitFun requires nsh ${version}`);
  return nsh.binary;
}

function installedComponent(component, env) {
  const binary = pinnedNsh(env);
  const runtime = env.NSH_RUNTIME || path.resolve(path.dirname(realpathSync(binary)), '../runtime');
  const dir = path.join(runtime, component);
  if (!existsSync(dir) && !env.NSH_RUNTIME) run(binary, ['component', 'add', component], root, env);
  return dir;
}

function resolveWebBuildConfig(env) {
  const target = 'wasm32-unknown-unknown';
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const compilerDirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'darwin') {
    compilerDirs.unshift('/opt/homebrew/opt/llvm/bin', '/usr/local/opt/llvm/bin');
  } else if (process.platform === 'win32' && env.ProgramFiles) {
    compilerDirs.push(path.join(env.ProgramFiles, 'LLVM', 'bin'));
  }
  const ndks = [env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT].filter(Boolean);
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || (process.platform === 'darwin' && path.join(homedir(), 'Library/Android/sdk'));
  if (sdk && existsSync(path.join(sdk, 'ndk'))) {
    ndks.push(...readdirSync(path.join(sdk, 'ndk')).sort().reverse().map(name => path.join(sdk, 'ndk', name)));
  }
  for (const ndk of ndks) {
    const prebuilts = path.join(ndk, 'toolchains', 'llvm', 'prebuilt');
    if (existsSync(prebuilts)) compilerDirs.push(...readdirSync(prebuilts).map(host => path.join(prebuilts, host, 'bin')));
  }
  const probeOptions = { env, windowsHide: true, encoding: 'utf8' };
  const compiler = env.CC_wasm32_unknown_unknown || env['CC_wasm32-unknown-unknown'] || compilerDirs
    .map(dir => path.join(dir, 'clang' + suffix))
    .find(bin => existsSync(bin) && spawnSync(bin, ['--target=wasm32', '-x', 'c', '-c', '-', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null'],
      { ...probeOptions, input: '' }).status === 0);
  if (!compiler) throw new Error('Building the NSH web runtime requires LLVM clang with wasm32 support. Set CC_wasm32_unknown_unknown to its path.');
  const ar = path.join(path.dirname(compiler), 'llvm-ar' + suffix);
  const cargoEnv = {
    ...env,
    CC_wasm32_unknown_unknown: compiler,
    AR_wasm32_unknown_unknown: env.AR_wasm32_unknown_unknown || env['AR_wasm32-unknown-unknown'] || (existsSync(ar) ? ar : 'llvm-ar'),
    // This distributable module needs the upstream stack and entropy settings
    // even when a desktop build supplies native-target flags through RUSTFLAGS.
    CARGO_ENCODED_RUSTFLAGS: ['-C', 'link-arg=-zstack-size=8388608', '--cfg', 'getrandom_backend="custom"'].join('\x1f'),
  };
  return { target, cargoEnv };
}

function webModuleCargoArgs(source, target, targetDir, development, env) {
  return [
    'build', '--lib', '--locked', '--manifest-path', path.join(source, 'Cargo.toml'),
    '--target', target, '--target-dir', targetDir, '--release', '--no-default-features',
    '--features', development ? 'dev' : 'browser,linkable',
    '--config', `paths = ${JSON.stringify(sharedSources(env))}`,
    '--config', 'profile.release.opt-level="z"', '--config', 'profile.release.lto="fat"',
    '--config', 'profile.release.codegen-units=1', '--config', 'profile.release.strip=true',
    '--config', 'profile.release.panic="abort"',
  ];
}

// nsh package links its browser runtime from a prebuilt Wasm module. Build
// that input from the matching published crate, using the same profile and
// flags as NSH's distribution. The dev host uses a different feature set.
function buildWebModule(web, development, env) {
  const source = crateSource('nsh-platform-web', checksum.web, [], env);
  const { target, cargoEnv } = resolveWebBuildConfig(env);
  const targetDir = path.join(path.dirname(web), 'cargo-target');
  const options = { cwd: source, env, windowsHide: true, encoding: 'utf8' };
  const libdir = execFileSync('rustc', ['--print', 'target-libdir', '--target', target], options).trim();
  if (!existsSync(libdir) || !readdirSync(libdir).some(name => name.startsWith('libcore-'))) {
    run('rustup', ['target', 'add', target], source, env);
  }
  run(env.CARGO || 'cargo', webModuleCargoArgs(source, target, targetDir, development, env), source, cargoEnv);
  copyFileSync(path.join(targetDir, target, 'release', 'nsh_platform_web.wasm'),
    path.join(web, development ? 'nsh-dev.wasm' : 'nsh-browser.wasm'));
  rmSync(targetDir, { recursive: true });
}

async function buildWebModuleAsync(web, development, env) {
  const source = crateSource('nsh-platform-web', checksum.web, [], env);
  const { target, cargoEnv } = resolveWebBuildConfig(env);
  const targetDir = path.join(path.dirname(web), 'cargo-target');
  const options = { cwd: source, env, windowsHide: true, encoding: 'utf8' };
  const libdir = execFileSync('rustc', ['--print', 'target-libdir', '--target', target], options).trim();
  if (!existsSync(libdir) || !readdirSync(libdir).some(name => name.startsWith('libcore-'))) {
    await runAsync('rustup', ['target', 'add', target], source, env);
  }
  await runAsync(env.CARGO || 'cargo', webModuleCargoArgs(source, target, targetDir, development, env), source, cargoEnv);
  copyFileSync(path.join(targetDir, target, 'release', 'nsh_platform_web.wasm'),
    path.join(web, development ? 'nsh-dev.wasm' : 'nsh-browser.wasm'));
  rmSync(targetDir, { recursive: true });
}

export function webRuntimeEnv(env, development = false) {
  const source = installedComponent('web', env);
  const patch = path.join(patches, 'web.patch');
  const module = development ? 'nsh-dev.wasm' : 'nsh-browser.wasm';
  const runtime = prepare(development ? 'web-dev' : 'web', [patch, textViewPatch, linkHintPatch, path.join(source, 'nsh.js'), path.join(source, module)], stage => {
    const web = path.join(stage, 'web');
    cpSync(source, web, { recursive: true });
    applyPatch(web, patch);
    buildWebModule(web, development, env);
  });
  return { ...env, NSH_RUNTIME: runtime };
}

export async function webRuntimeEnvAsync(env, development = false) {
  const source = installedComponent('web', env);
  const patch = path.join(patches, 'web.patch');
  const module = development ? 'nsh-dev.wasm' : 'nsh-browser.wasm';
  const runtime = await prepareAsync(
    development ? 'web-dev' : 'web',
    [patch, textViewPatch, linkHintPatch, path.join(source, 'nsh.js'), path.join(source, module)],
    async stage => {
      const web = path.join(stage, 'web');
      cpSync(source, web, { recursive: true });
      applyPatch(web, patch);
      await buildWebModuleAsync(web, development, env);
    },
  );
  return { ...env, NSH_RUNTIME: runtime };
}

// Generated mobile crates are built by NSH itself. A config file keeps paths
// with spaces out of the shell, and the CARGO_ key invalidates NSH's own
// native artifact fingerprint when the staged crate changes.
function mobileCargoEnv(env, paths) {
  const wrapper = prepare('mobile-cargo-' + sha256(paths.join('\n')).slice(0, 16), [], stage => {
    writeFileSync(path.join(stage, 'paths.toml'), `paths = ${JSON.stringify(paths)}\n`);
    writeFileSync(path.join(stage, 'cargo'), '#!/bin/sh\nexec "$OPENBITFUN_CARGO" --config "$CARGO_OPENBITFUN_NSH_CONFIG" "$@"\n', { mode: 0o755 });
    writeFileSync(path.join(stage, 'cargo.cmd'), '@echo off\r\n"%OPENBITFUN_CARGO%" --config "%CARGO_OPENBITFUN_NSH_CONFIG%" %*\r\n');
  });
  return { ...env, CARGO: path.join(wrapper, process.platform === 'win32' ? 'cargo.cmd' : 'cargo'),
    OPENBITFUN_CARGO: env.CARGO || 'cargo', CARGO_OPENBITFUN_NSH_CONFIG: path.join(wrapper, 'paths.toml') };
}

export function iosRuntimeEnv(env) {
  return mobileCargoEnv(env, [...sharedSources(env), platformSource('ios', env)]);
}

// The HarmonyOS adapter is a separately locked NSH module. Give this build
// its own installed copy so other NSH applications keep their upstream module.
export function harmonyRuntimeEnv(env) {
  const lock = path.join(root, 'src/apps/mobile-nsh/nsh.lock');
  const adapter = JSON.parse(readFileSync(lock, 'utf8')).packages.find(pkg => pkg.name === 'nsh-platform-harmonyos');
  const patch = path.join(patches, 'harmonyos.patch');
  const home = prepare('harmonyos', [lock, patch], stage => {
    const url = new URL(adapter.source.slice(4).split('?')[0]);
    const repository = path.join(env.NSH_HOME || path.join(homedir(), '.nsh'), 'nshms', '.git', url.hostname, url.pathname.slice(1));
    const archive = path.join(stage, 'source.tar');
    const args = ['archive', '--format=tar', '-o', archive, adapter.commit];
    try {
      execFileSync('git', ['-C', repository, ...args], { windowsHide: true, stdio: 'pipe' });
    } catch {
      const clone = path.join(stage, 'source');
      run('git', ['init', '--bare', clone], stage, env);
      run('git', ['-C', clone, 'fetch', '--depth=1', url.href, adapter.commit], stage, env);
      run('git', ['-C', clone, ...args], stage, env);
      rmSync(clone, { recursive: true });
    }
    const dest = path.join(stage, 'nshms', adapter.dir);
    mkdirSync(dest, { recursive: true });
    run('tar', ['-xf', archive], dest, env);
    rmSync(archive);
    applyPatch(dest, patch);
  });
  return { ...env, NSH_HOME: home };
}

export function androidRuntimeEnv(env) {
  const source = platformSource('android', env);
  const animator = path.join(patches, 'FrameAnimator.java');
  const runtime = prepare('dex', [path.join(patches, 'android.patch'), animator], stage => {
    const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || (process.platform === 'win32'
      ? path.join(env.LOCALAPPDATA, 'Android/Sdk') : path.join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'));
    const jar = path.join(sdk, 'platforms/android-35/android.jar');
    const build = readdirSync(path.join(sdk, 'build-tools')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    const jdk = name => env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', name) : name;
    const classes = path.join(stage, 'classes');
    mkdirSync(classes);
    const java = path.join(source, 'java');
    const files = readdirSync(java, { recursive: true }).filter(file => file.endsWith('.java')).map(file => path.join(java, file));
    // javac argument files handle source paths with spaces and Windows command length limits.
    writeFileSync(path.join(stage, 'sources.txt'), [...files, animator].map(file => JSON.stringify(file)).join('\n'));
    run(jdk('javac'), ['--release', '17', '-encoding', 'UTF-8', '-classpath', jar, '-d', classes, '@sources.txt'], stage, env);
    run(jdk('jar'), ['cf', 'classes.jar', '-C', classes, '.'], stage, env);
    run(jdk('java'), ['-cp', path.join(sdk, 'build-tools', build, 'lib/d8.jar'), 'com.android.tools.r8.D8',
      '--min-api', '26', '--lib', jar, '--output', stage, 'classes.jar'], stage, env);
    // NSH enumerates these ABI directories, builds the app’s own libnsh.so for
    // each requested ABI, and copies our dex into the package.
    for (const mode of ['dev', 'release']) {
      const dest = path.join(stage, 'android', mode);
      for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86_64']) mkdirSync(path.join(dest, 'lib', abi), { recursive: true });
      copyFileSync(path.join(stage, 'classes.dex'), path.join(dest, 'classes.dex'));
    }
    for (const file of ['classes', 'classes.jar', 'classes.dex', 'sources.txt']) rmSync(path.join(stage, file), { recursive: true });
  });
  return { ...env, NSH_RUNTIME: runtime };
}

export function runtimeEnv(target, env, development = false) {
  switch (target) {
    case 'web': return webRuntimeEnv(env, development);
    case 'android': return mobileCargoEnv(androidRuntimeEnv(env), sharedSources(env));
    case 'harmonyos': return mobileCargoEnv(harmonyRuntimeEnv(env), sharedSources(env));
    case 'ios':
    case 'ios-simulator': return iosRuntimeEnv(env);
    default: throw new Error(`Unsupported NSH target: ${target}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const target = args.indexOf('--target');
  if (target < 0) throw new Error('Specify the NSH target with --target');
  run(pinnedNsh(process.env), args, process.cwd(), runtimeEnv(args[target + 1], process.env, args[0] !== 'package'));
}
