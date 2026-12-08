import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BLOCKING_KINDS, classifyChannel } from '../../scripts/audit-playability.mjs';

const catalogDir = path.join(process.cwd(), 'public/katalog');
const playlists = fs.readdirSync(catalogDir).filter(name => name.endsWith('.json')).sort();
const channels = playlists.flatMap((file) => {
  const payload = JSON.parse(fs.readFileSync(path.join(catalogDir, file), 'utf8'));
  return (payload.channels || []).map(channel => ({ ...channel, file }));
});

test('no bundled channel is unplayable because of its URL shape', () => {
  const blocking = channels
    .map(channel => ({ channel, result: classifyChannel(channel) }))
    .filter(({ result }) => BLOCKING_KINDS.has(result.kind))
    .map(({ channel, result }) => `${channel.file}: ${result.kind} — ${channel.name} (${result.detail || 'tanpa detail'})`);
  assert.deepEqual(blocking, [], `kanal dengan URL yang pasti gagal diputar:\n${blocking.join('\n')}`);
});

test('catalog keeps provider URLs whose closing parenthesis is part of the link', () => {
  // manifest(format=m3u8-cmaf) hanya sah dengan ")" di ujung; dulu parser memotongnya.
  const gstv = channels.filter(channel => channel.name === 'GSTV (720p)');
  assert.ok(gstv.length > 0, 'GSTV (720p) harus ada di katalog');
  for (const channel of gstv) {
    assert.match(channel.url, /manifest\(format=m3u8-cmaf\)$/, `${channel.file}: ${channel.url}`);
    assert.equal((channel.url.match(/\(/g) || []).length, (channel.url.match(/\)/g) || []).length);
  }
});

test('catalog no longer links to share pages or directory listings', () => {
  for (const channel of channels) {
    assert.doesNotMatch(channel.url, /bit\.ly|sfile\.co/i, `${channel.name} memakai tautan berbagi`);
    assert.ok(!/#EXTINF/i.test(channel.url), `${channel.name} memuat sisa baris playlist`);
    assert.ok(!new URL(channel.url).pathname.endsWith('/'), `${channel.name} menunjuk direktori, bukan berkas siaran`);
  }
});
