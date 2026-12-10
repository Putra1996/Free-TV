import { memo, useEffect, useState } from 'react';
import { Globe2 } from 'lucide-react';
import { isStaticHost } from '../lib/runtime.js';

export function brandFor(name = '') {
  if (/national geographic|nat geo/i.test(name)) return 'natgeo';
  if (/\bhbo\b/i.test(name)) return 'hbo';
  if (/espn/i.test(name)) return 'espn';
  if (/cnn/i.test(name)) return 'cnn';
  if (/discovery/i.test(name)) return 'discovery';
  if (/cartoon network/i.test(name)) return 'cartoon';
  if (/disney/i.test(name)) return 'disney';
  if (/\btnt\b/i.test(name)) return 'tnt';
  if (/animal planet/i.test(name)) return 'animal';
  if (/\b(rcti|sctv|indosiar|trans\s*7|trans\s*tv|tvri|kompas|metro\s*tv|inews|mdtv|moji|antv|gtv|mnctv|tvone|btv|rtv)\b/i.test(name)) return 'idtv';
  if (/\b(amc|axn|a&e|ae hd|fx|mtv)\b/i.test(name)) return 'wordmark';
  return 'generic';
}

const TRUSTED_LOGO_HOST_RE = /^(?:upload\.wikimedia\.org|raw\.githubusercontent\.com|mimipipi22\.github\.io|a\.espncdn\.com|d229kpbsb5jevy\.cloudfront\.net)$/i;

function buildLogoCandidates(rawUrl) {
  if (!rawUrl) return [];
  const trimmed = String(rawUrl).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('/api/image') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return [trimmed];
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return [];
    if (isStaticHost()) {
      const pageOrigin = typeof globalThis.location?.origin === 'string' ? globalThis.location.origin : '';
      return pageOrigin && parsed.origin === pageOrigin ? [parsed.href] : [];
    }
    if (!TRUSTED_LOGO_HOST_RE.test(parsed.hostname)) return [];
    return [parsed.href];
  } catch {
    return [];
  }
}

const ChannelLogo = memo(function ChannelLogo({ channel, small = false }) {
  const candidates = buildLogoCandidates(channel.logoUrl || channel.logo);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setAttempt(0); }, [channel.logoUrl, channel.logo]);

  const brand = brandFor(channel.name);
  const name = channel.name.replace(/\([^)]*\)/g, '').replace(/\b(HD|FHD|SD|4K|UHD)\b/gi, '').trim() || channel.name;

  if (attempt < candidates.length) {
    return (
      <img
        className={`channel-image ${small ? 'small' : ''}`}
        src={candidates[attempt]}
        alt=""
        // Dimensi eksplisit: browser sudah tahu kotak logo sebelum CSS/gambar
        // tiba, sehingga tidak ada pergeseran tata letak saat lambat jaringan.
        width={small ? 48 : 110}
        height={small ? 35 : 58}
        loading="lazy"
        decoding="async"
        onError={() => setAttempt(prev => prev + 1)}
        referrerPolicy="no-referrer"
      />
    );
  }

  return <div className={`channel-logo logo-${brand} ${small ? 'small' : ''}`} aria-hidden="true">
    {brand === 'natgeo' ? <><i /><span>NATIONAL<br />GEOGRAPHIC</span></>
      : brand === 'hbo' ? <><b>HBO</b>{!/^hbo$/i.test(name) && <small>{name.replace(/^hbo\s*/i, '')}</small>}</>
      : brand === 'espn' ? <b>ESPN{(/espn\s*([2-7])/i.exec(name) || [])[1] || ''}</b>
      : brand === 'cnn' ? <><b>CNN</b><small>{/indonesia/i.test(name) ? 'INDONESIA' : /espanol/i.test(name) ? 'EN ESPAÑOL' : 'INTERNATIONAL'}</small></>
      : brand === 'discovery' ? <><div><Globe2 /><b>Discovery</b></div>{!/^(discovery|discovery channel)$/i.test(name) && <small>{name.replace(/^discovery\s*/i, '')}</small>}</>
      : brand === 'cartoon' ? <><div><b>C</b><b>N</b></div><small>CARTOON NETWORK</small></>
      : brand === 'disney' ? <><b>Disney</b><small>{/jr|junior/i.test(name) ? 'JUNIOR' : 'CHANNEL'}</small></>
      : brand === 'tnt' ? <b>TNT</b>
      : brand === 'animal' ? <><b>animal</b><span>planet</span></>
      : brand === 'wordmark' ? <b>{/^ae$/i.test(name) ? 'A&E' : name}</b>
      : <b className={name.length > 15 ? 'long-name' : ''}>{name}</b>}
  </div>;
});

export default ChannelLogo;
