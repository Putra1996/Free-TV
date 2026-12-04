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

  // Advertised as beIN, but independent listings identify the feed differently.
  return host === 'cdn-uw2-prod.tsv2.amagi.tv' && path.includes('/amg02873-kravemedia-mtrspt1-distrotv/');
}
