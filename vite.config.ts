import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

const isStaticSpa = process.env.STATIC_SPA === '1';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    tanstackStart(
      isStaticSpa
        ? {
            spa: {
              enabled: true,
            },
          }
        : undefined
    ),
    ...(isStaticSpa
      ? []
      : [
          nitro({
            plugins: ['./src/server/nitro-plugin.ts'],
          }),
        ]),
    viteReact(),
  ],
  server: {
    host: '127.0.0.1',
    port: 8780,
  },
});
