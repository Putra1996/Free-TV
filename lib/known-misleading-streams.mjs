// Exact stream identities that have been observed under misleading labels.
// Keep this shared by catalog filtering and HLS manifest validation: an M3U
// entry can hide the same stream behind another provider's master playlist.
// Stream ids of the six HBO entries that advertise ClearKey while their MPD
// only carries Widevine/PlayReady (Amazon license server), see the HBO note
// below. Kept as a compact id list so the eager bundle stays under budget.
const HBO_DRM_ONLY_DASH_ID_RE = /\/clients\/dash\/enc\/(?:xrs2ntety1|zilmviiwo5|cmtyd9kpfe|f6ns8qsqde|u7xfabrc5b|pybcooahnm)\//;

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

  // HBO group, retested 2026-12-11 after the "hanya 2 channel HBO yang bisa
  // dibuka" report: users see "Online" (the manifest answers 200) yet pressing
  // play never shows video. These six Amazon AIV/akamaihd cenc.mpd feeds are
  // labelled org.w3.clearkey, but the MPD only declares Widevine + PlayReady
  // with the Amazon license server (prls.atv-ps.amazon.com/cdp), and the KODIPROP
  // "license_key" is a stale pair whose keyId is just the Widevine KID lifted
  // from the PSSH. Nothing in the browser can decrypt them, so they are dropped
  // rather than left in the catalog as dead "Online" cards. The two HBO feeds
  // that do play (AstaTV HBO HD and the Vietnam mytvnet ClearKey feed) stay.
  // Scope is intentionally exact: other AIV entries are not affected by this
  // finding until each one is tested on its own.
  if ((host === 'a201aivottlinear-a.akamaihd.net' || host === 'aiv-cdn.net' || host.endsWith('.aiv-cdn.net'))
    && HBO_DRM_ONLY_DASH_ID_RE.test(path)) return true;

  // Advertised as beIN, but independent listings identify the feed differently.
  return host === 'cdn-uw2-prod.tsv2.amagi.tv' && path.includes('/amg02873-kravemedia-mtrspt1-distrotv/');
}
