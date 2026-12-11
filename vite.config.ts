import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    tanstackStart(),
    nitro({
      plugins: ['./src/server/nitro-plugin.ts'],
    }),
    viteReact(),
  ],
  server: {
    host: '127.0.0.1',
    port: 8780,
  },
});
