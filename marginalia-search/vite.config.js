import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the Express server (server.js --dev) mounts Vite as
// middleware, so the browser and the API share one origin and one port.
export default defineConfig({
  plugins: [react()],
});
