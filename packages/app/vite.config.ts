import react from '@vitejs/plugin-react-swc';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const source = (path: string) =>
  fileURLToPath(new URL(`../${path}/index.ts`, import.meta.url));

/**
 * https://vite.dev/config/
 * @type {import('vite').UserConfig}
 *  */
export default defineConfig({
  plugins: [react()],

  base: '/erase2d',

  resolve: {
    alias: {
      // run against the sources of the packages, not against their builds
      '@erase2d/core': source('core'),
      '@erase2d/canvas2d': source('canvas2d'),
      '@erase2d/fabric': source('fabric'),
    },
  },

  define: {
    'import.meta.env.PACKAGE_VERSION': JSON.stringify(
      process.env.npm_package_version
    ),
  },
});
