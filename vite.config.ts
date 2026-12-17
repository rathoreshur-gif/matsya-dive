import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// One self-contained HTML file: it can be opened straight off a USB stick at a
// venue with no network, no server and nothing installed but a browser.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile({ removeViteModuleLoader: true })],
  assetsInclude: ['**/*.glb'],
  build: { target: 'es2021', assetsInlineLimit: 1e8, cssCodeSplit: false, chunkSizeWarningLimit: 1e5 },
});
