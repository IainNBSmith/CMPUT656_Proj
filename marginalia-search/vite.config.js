import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the Express server (server.js --dev) mounts Vite as
// middleware, so the browser and the API share one origin and one port.
export default defineConfig({
  plugins: [react()],
  server: {
    // Extra host names the development server answers to, e.g. 'something.ngrok-free.app'.
    // Only used by `npm run dev`; `npm start` does not check the host name.
    allowedHosts: ['sleet-clarify-wizard.ngrok-free.dev'],
  },
});
