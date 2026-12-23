import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  server: { host: true, proxy: { '/api': 'http://127.0.0.1:5210' } },
  build: {
    rollupOptions: {
      input: { main: path.resolve(import.meta.dirname, 'index.html'), studio: path.resolve(import.meta.dirname, 'studio/index.html') },
    },
  },
  // MapLibre 6 resolves its worker relative to its own module; prebundling moves the module and
  // breaks that path ("Worker failed to load").
  optimizeDeps: { exclude: ['maplibre-gl'] },
});
