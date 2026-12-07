import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { host: true },
  // MapLibre 6 resolves its worker relative to its own module; prebundling moves the module and
  // breaks that path ("Worker failed to load").
  optimizeDeps: { exclude: ['maplibre-gl'] },
});
