import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  // Load VITE_* variables from the monorepo root .env file.
  envDir: path.resolve(__dirname, '../..'),
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
  },
});
