// Beberapa CDN (mis. DensTV) mengirim segmen .ts dengan Content-Type aneh
// (`text/vnd.trolltech.linguist`). Pemutar yang ketat menolak segmen seperti itu,
// jadi relay menormalkan tipe media berdasarkan ekstensi, bukan percaya upstream.
export function normalizeMediaContentType(rawUrl = '', contentType = '') {
  const type = String(contentType || '').toLowerCase();
  const url = String(rawUrl || '');
  if (/\.ts(?:$|[?#])/i.test(url) && !type.startsWith('video/')) return 'video/mp2t';
  if (/\.(?:m4s|mp4)(?:$|[?#])/i.test(url) && !/^(?:video|audio)\//.test(type)) return 'video/mp4';
  if (/\.aac(?:$|[?#])/i.test(url) && !type.startsWith('audio/')) return 'audio/aac';
  return contentType || '';
}
