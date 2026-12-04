import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const archiveMember = /await unpack\("([^"]+)"\)/g;
const fontUri = /data:font\/woff2;base64,[A-Za-z0-9+/=]+/g;
const fontReference = /@@openbitfun-font:([0-9a-f]{64})@@/g;
const hash = uri => createHash('sha256').update(uri).digest('hex');
const decode = value => gunzipSync(Buffer.from(value, 'base64')).toString('utf8');
const encode = text => gzipSync(text, { level: 9 }).toString('base64');

function archiveFonts(archive) {
  const members = Array.from(archive.matchAll(archiveMember), match => decode(match[1]));
  if (members.length !== 2) throw new Error('Expected two whiteboard font archive members');
  return new Map(members.flatMap(member => (member.match(fontUri) ?? []).map(uri => [hash(uri), uri])));
}

export function packBuiltinRuntime(archive, css, js) {
  const fonts = archiveFonts(archive);
  return [css, js].map(member => encode(member.replace(fontUri, uri => {
    const digest = hash(uri);
    if (!fonts.has(digest)) throw new Error('A built-in whiteboard font is absent from the pinned archive');
    return '@@openbitfun-font:' + digest + '@@';
  }))).join('\n') + '\n';
}

export function decodeBuiltinRuntime(archive, packed) {
  const fonts = archiveFonts(archive);
  const members = packed.trimEnd().split('\n');
  if (members.length !== 2) throw new Error('Expected two packed whiteboard runtime members');
  return members.map(member => decode(member).replace(fontReference, (_, digest) => {
    const uri = fonts.get(digest);
    if (!uri) throw new Error('Missing archived whiteboard font ' + digest);
    return uri;
  }));
}

export function builtinRuntimeLoader(archive, packed) {
  const members = decodeBuiltinRuntime(archive, packed);
  let index = 0;
  return archive.replaceAll(archiveMember, () => 'await unpack("' + encode(members[index++]) + '")');
}
