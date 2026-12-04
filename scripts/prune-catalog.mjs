import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneQuarantinedM3u } from '../lib/catalog-curation.mjs';
import { isQuarantinedStreamUrl, parseM3U } from '../lib/playlist.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'public/katalog');
const manifestPath = path.join(directory, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const changes = [];
for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.m3u')).sort()) {
  const filename = path.join(directory, file);
  const original = fs.readFileSync(filename, 'utf8');
  const { content, removed } = pruneQuarantinedM3u(original);
  if (!removed) continue;
  const before = parseM3U(original, { deduplicate: false, maxChannels: 30001 }).channels;
  const remaining = /^(?!\s*#)\s*https?:\/\//im.test(content)
    ? parseM3U(content, { deduplicate: false, maxChannels: 30001 }).channels : [];
  if (before.length >= 30001) throw new Error(`Cannot safely prune ${file}: mirror exceeds the entry limit.`);
  const expected = before.filter(channel => isQuarantinedStreamUrl(channel.url)).length;
  if (removed !== expected || before.length - remaining.length !== removed || remaining.some(channel => isQuarantinedStreamUrl(channel.url))) {
    throw new Error(`Cannot safely prune ${file}: parsed entries and raw lines do not agree.`);
  }
  const uniqueCount = new Set(remaining.map(channel => channel.url)).size;
  const slug = file.replace(/\.m3u$/, '');
  if (manifest.sources?.[slug]) manifest.sources[slug].channels = uniqueCount;
  changes.push({ filename, content, removed });
}
// Validate every file before changing any mirror or its manifest.
for (const item of changes) fs.writeFileSync(item.filename, item.content, 'utf8');
if (changes.length) fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Removed ${changes.reduce((sum, item) => sum + item.removed, 0)} quarantined entries from ${changes.length} bundled playlists.`);
