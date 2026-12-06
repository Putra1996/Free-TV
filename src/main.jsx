import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import './streaming.css';
import { applyPerfMode, currentPerfMode } from './lib/device-profile.js';

// Perangkat TV / kelas bawah langsung dibuka dalam mode ringan supaya paint
// pertama tidak tersendat animasi, blur, dan bayangan berat.
applyPerfMode(currentPerfMode());

try {
  const rawTheme = JSON.parse(localStorage.getItem('tivora.theme.v1') || '"dark"');
  const resolved = rawTheme === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark')
    : (rawTheme === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.theme = resolved;
} catch {
  document.documentElement.dataset.theme = 'dark';
}

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px', background: '#121313', color: '#eef0eb', fontFamily: 'system-ui, sans-serif' }}>
          <div style={{ maxWidth: '420px', textAlign: 'center' }}>
            <h1 style={{ fontSize: '20px', marginBottom: '8px' }}>Putra perlu dimuat ulang</h1>
            <p style={{ fontSize: '14px', opacity: 0.78, marginBottom: '18px' }}>
              Terjadi kendala saat menyiapkan tampilan dari data tersimpan di browser.
            </p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => window.location.reload()}
                style={{ padding: '10px 16px', borderRadius: '999px', border: 'none', background: '#d7ff64', color: '#121313', fontWeight: 600, cursor: 'pointer' }}
              >
                Muat ulang
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.removeItem('tivora.playlists.v1');
                    localStorage.removeItem('tivora.preset-pack.v3');
                  } catch {}
                  window.location.reload();
                }}
                style={{ padding: '10px 16px', borderRadius: '999px', border: '1px solid rgba(255,255,255,0.2)', background: 'transparent', color: '#eef0eb', cursor: 'pointer' }}
              >
                Reset playlist & muat ulang
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>,
);
