import { defineConfig } from 'vite';
import { localFolder } from './local-folder.mjs';

// Relative base so the built bundle works when hosted in a subfolder or opened
// via a static file server.
export default defineConfig({
  base: './',
  plugins: [localFolder()],
  server: { open: true, port: 5330 },
  build: { outDir: 'dist', assetsInlineLimit: 0 },
});
