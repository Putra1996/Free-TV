// Deterministic library state for browser tests. Do not overwrite it on reload:
// several tests intentionally verify that favorites, sources and settings persist.
export async function seedLibrary(page, source) {
  // Keep ordinary UI/playback tests independent of the live XMLTV source.
  // Guide-specific tests can register their own more recent route handlers.
  await page.route('**/api/guide', route => route.fulfill({ status: 503, json: { error: 'Synthetic guide unavailable' } }));
  await page.route('https://raw.githubusercontent.com/AqFad2811/epg/main/indonesia.xml', route => route.fulfill({ status: 503, body: '' }));
  await page.addInitScript(initialSource => {
    if (!localStorage.getItem('tivora.playlists.v1')) {
      localStorage.setItem('tivora.playlists.v1', JSON.stringify([initialSource]));
      localStorage.setItem('tivora.preset-pack.v20', JSON.stringify('applied'));
    }
  }, source);
}

export async function mockOnlineProbes(page) {
  await page.route('**/api/probe', route => {
    const channels = route.request().postDataJSON()?.channels || [];
    return route.fulfill({
      json: {
        ok: true,
        results: Object.fromEntries(channels.map(channel => [channel.id, 'online'])),
        networkBlockedIds: [],
      },
    });
  });
}
