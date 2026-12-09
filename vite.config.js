import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function tivoraHtmlPlugin() {
  return {
    name: 'tivora-html-entry',
    enforce: 'pre',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/\s*<meta[^>]*data-pages-csp[^>]*>/i, '')
          .replace('href="./public/favicon.svg"', 'href="/favicon.svg"')
          .replace('href="./public/manifest.webmanifest"', 'href="/manifest.webmanifest"')
          .replace('href="./public/fonts/fonts.css"', 'href="/fonts/fonts.css"')
          .replace(/\s*<link[^>]*data-pages-css[^>]*>/i, '')
          .replace(/<script[^>]*data-pages-boot[^>]*><\/script>/i, '<script type="module" src="/src/main.jsx"></script>');
      },
    },
  };
}

// Build statis (Vercel/Docker) tidak memakai boot.js milik Pages, sehingga flag
// relay Cloudflare harus ditanam di HTML hasil build. Cakupannya tetap dibatasi
// oleh hasDefaultCloudflareRelay(): hanya host free-tv*.vercel.app dan build
// Pages pemilik yang benar-benar memakai Worker ini.
function tivoraRuntimeFlagsPlugin() {
  return {
    name: 'tivora-runtime-flags',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const flags = '<script>globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true;</script>';
        return html.includes('__TIVORA_CLOUDFLARE_RELAY__') ? html : html.replace('</head>', `    ${flags}\n  </head>`);
      },
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [tivoraHtmlPlugin(), tivoraRuntimeFlagsPlugin(), react(), tailwindcss()],
  // Pre-bundle lazy player dependencies on a cold dev server. Discovering
  // them on first playback otherwise makes Vite reload and close the player.
  optimizeDeps: { include: ['react', 'react-dom/client', 'lucide-react', 'hls.js', 'mpegts.js', 'shaka-player'] },
  server: { host: '0.0.0.0', port: 3000, allowedHosts: true, cors: true },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/hls.js')) return 'hls';
          if (id.includes('node_modules/mpegts.js')) return 'mpegts';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react-vendor';
          if (id.includes('node_modules/lucide-react')) return 'icons';
        },
      },
    },
  },
});
