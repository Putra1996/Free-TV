// Deterministic library state for browser tests. Do not overwrite it on reload:
// several tests intentionally verify that favorites, sources and settings persist.
export async function seedLibrary(page, source) {
  await page.addInitScript(initialSource => {
    if (!localStorage.getItem('tivora.playlists.v1')) {
      localStorage.setItem('tivora.playlists.v1', JSON.stringify([initialSource]));
      localStorage.setItem('tivora.preset-pack.v18', JSON.stringify('applied'));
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
