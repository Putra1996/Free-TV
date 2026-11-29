import { access, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFfmpegBinary } from '../../lib/transcoder.mjs';

export const mediaDirectory = fileURLToPath(new URL('../../artifacts/test-media-v2/', import.meta.url));
export const sizes = [
  { height: 480, width: 854, bandwidth: 350000, color: '0x283a54' },
  { height: 720, width: 1280, bandwidth: 1100000, color: '0x3f5032' },
  { height: 1080, width: 1920, bandwidth: 2500000, color: '0x623e2e' },
  { height: 2160, width: 3840, bandwidth: 7000000, color: '0x394b61' },
];

export async function generateMedia() {
  try { await access(path.join(mediaDirectory, 'complete.json')); return; } catch {}
  await mkdir(mediaDirectory, { recursive: true });
  for (const item of sizes) {
    const directory = path.join(mediaDirectory, String(item.height));
    await mkdir(directory, { recursive: true });
    const args = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${item.color}:size=${item.width}x${item.height}:rate=10`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '32', '-threads', '2', '-pix_fmt', 'yuv420p', '-g', '20', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(directory, 'segment_%03d.ts'), '-y', path.join(directory, 'index.m3u8')];
    await new Promise((resolve, reject) => {
      const child = spawn(resolveFfmpegBinary(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let error = '';
      child.stderr.on('data', chunk => { error += String(chunk); });
      child.on('error', reject);
      child.on('exit', code => code === 0 ? resolve() : reject(new Error(error)));
    });
    console.log(`Synthetic HLS fixture generated: ${item.width}x${item.height}, 10 fps, 60 seconds`);
  }
  await writeFile(path.join(mediaDirectory, 'complete.json'), JSON.stringify({ generated: new Date().toISOString(), sizes, note: 'Synthetic functional test fixtures. Not a throughput benchmark or real TV feed.' }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generateMedia();
