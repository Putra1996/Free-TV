// Relay mandiri untuk VPS / Always Free tier (mis. Oracle Cloud Always Free).
// Memakai ulang logika api/relay.js yang berbasis Request/Response standar,
// jadi perilakunya sama dengan relay Vercel (rewrite playlist, header sumber,
// dukungan range untuk segmen video).
//
// Jalankan:  node deploy/relay-server.mjs
// Variabel lingkungan opsional:
//   PORT=8787
//   PUBLIC_ORIGIN=https://relay.contoh.com   (wajib bila di belakang reverse proxy)
//
// Contoh di belakang Caddy:
//   relay.contoh.com {
//     reverse_proxy 127.0.0.1:8787
//   }
// Lalu isi "Relay cadangan tambahan" di Pengaturan dengan https://relay.contoh.com

import http from 'node:http';
import { Readable } from 'node:stream';
import handler from '../api/relay.js';

const port = Number(process.env.PORT || 8787);
const publicOrigin = String(process.env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');

function publicBase(req) {
  if (publicOrigin) return publicOrigin;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${port}`).split(',')[0].trim();
  return `${proto}://${host}`;
}

const server = http.createServer(async (req, res) => {
  try {
    // Origin publik dipakai relay untuk menulis ulang URL playlist agar tetap
    // bisa diakses perangkat (bukan http://127.0.0.1 di balik proxy).
    const request = new Request(new URL(req.url || '/', publicBase(req)), {
      method: req.method,
      headers: req.headers,
    });
    const response = await handler(request);
    const headers = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    res.writeHead(response.status, headers);
    if (req.method === 'HEAD' || !response.body) { res.end(); return; }
    Readable.fromWeb(response.body).pipe(res);
  } catch (error) {
    console.error('relay error', error?.message || error);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Relay gagal menghubungi sumber siaran.' }));
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Relay Tivora siap di http://0.0.0.0:${port}/?url=<stream> (origin publik: ${publicOrigin || 'mengikuti header request'})`);
});
