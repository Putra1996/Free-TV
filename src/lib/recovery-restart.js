// Dipisah dari playback-engine supaya chunk Player tetap ringan.
// Dipakai saat anggaran pemulihan habis: satu pembangunan ulang penuh dengan
// sesi HLS baru, lalu pengawas waktu memastikan pengguna tidak dibiarkan diam
// di "upaya 3/3" bila penyedia tetap menolak.
export function restart(engine, pipeline, message) {
  if (pipeline.context.hardRebuild) { engine.fail(pipeline, message); return; }
  pipeline.context.hardRebuild = true;
  engine.emit({ status: 'recovering', notice: 'Menyambungkan ulang siaran dari awal…' });
  try { pipeline.hls?.destroy?.(); } catch {}
  pipeline.hls = null;
  engine.startHlsPipeline(pipeline);
  const guard = setTimeout(() => {
    pipeline.timers.delete(guard);
    if (engine.active(pipeline) && engine.state.status !== 'playing') {
      engine.fail(pipeline, 'Penyedia menutup sambungan berulang. Tekan Coba lagi atau pilih server lain.');
    }
  }, 12000);
  pipeline.timers.add(guard);
}
