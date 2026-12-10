// Exact stream identities that have been observed under misleading labels.
// Keep this shared by catalog filtering and HLS manifest validation: an M3U
// entry can hide the same stream behind another provider's master playlist.
export function isKnownMisleadingStreamUrl(rawUrl = '') {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return false; }
  if (!/^https?:$/.test(parsed.protocol)) return false;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  let path = parsed.pathname;
  try { path = decodeURIComponent(path); } catch {}
  path = path.toLowerCase();

  // Both tested Dens s07 feeds showed CGTN rather than the advertised ANTV.
  // Do not relabel them as CGTN: upstream can change or vary by geography.
  if ((host === 'dens.tv' || host.endsWith('.dens.tv')) && /^\/s\/s07(?:\/|$)/.test(path)) return true;

  // These two GitHub-listed master playlists were observed pointing to s07.
  // Exact host and path matching avoids quarantining unrelated nng streams.
  if ((host === 'khano.nng.cloudns.us' || host === 'cdn.nng.cloudns.us')
    && path === '/live/m3u8/id/b630a001384603f.m3u8') return true;

  // HBO group, tested 2026-12-10. Two families of endpoints cannot serve the
  // live channel they are labelled with:
  //  - cdn.useetv.com/live/{hbo,hbofam,hbohits,hbosig} now answer 401 with a
  //    landing page redirect; the few 200 responses are not HLS manifests.
  //  - delivery.tvprem.net/stream/hbo* answer 200 but redirect to one fixed
  //    2024 recording on cdn.macan.tv, so the label promises a live feed that
  //    is really an old file.
  // The working HBO feed lives on astatv (see public/katalog), so dropping the
  // dead copies removes dead ends without removing the channel.
  if (host === 'cdn.useetv.com' && /^\/live\/(?:hbo|hbofam|hbohits|hbosig)\//.test(path)) return true;
  if (host === 'delivery.tvprem.net' && /^\/stream\/hbo(?:_family|_hits|_signature)?\//.test(path)) return true;

  // Advertised as beIN, but independent listings identify the feed differently.
  return host === 'cdn-uw2-prod.tsv2.amagi.tv' && path.includes('/amg02873-kravemedia-mtrspt1-distrotv/');
}
