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
          .replace('href="./public/fonts/fonts.css"', 'href="/fonts/fonts.css"')
          .replace(/\s*<link[^>]*data-pages-css[^>]*>/i, '')
          .replace(/<script[^>]*data-pages-boot[^>]*><\/script>/i, '<script type="module" src="/src/main.jsx"></script>');
      },
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [tivoraHtmlPlugin(), react(), tailwindcss()],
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
