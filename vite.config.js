import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';

// Frontend-only PoC. pdfjs-dist ships an ESM worker that Vite resolves via
// `new URL(..., import.meta.url)` in the helper; no extra worker config needed here.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    open: true,
  },
  optimizeDeps: {
    // tesseract.js and pdfjs pull in large deps; let Vite pre-bundle them.
    include: ['tesseract.js', 'mrz', 'exifr', '@techstark/opencv-js'],
    exclude: ['pdfjs-dist'],
  },
});
