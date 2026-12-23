import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The full-stack test (playwright.fullstack.config.js) runs the backend on its own port.
const backendPort = process.env.ALPHASURFACE_BACKEND_PORT ?? 8000

const proxy = {
  '/ws': {
    target: `ws://localhost:${backendPort}`,
    ws: true,
  },
  '/api': {
    target: `http://localhost:${backendPort}`,
    changeOrigin: true,
  },
}

export default defineConfig({
  plugins: [react()],
  // host: true lets a tablet on the same network open the dev server.
  server: { host: true, proxy },
  preview: { host: true, proxy },
})
