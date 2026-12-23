import { defineConfig } from '@playwright/test'
import base from './playwright.config.js'

// Runs the real frontend against the real backend (needs uv), with
// e2e-fullstack/fakeClaude.js in place of Claude. Own ports, so servers you
// have open are left alone.
const FRONTEND = 5198
const BACKEND = 8198
const CLAUDE = 8197

export default defineConfig({
  ...base,
  testDir: './e2e-fullstack',
  workers: 1, // the backend holds one board, shared by every browser
  use: { ...base.use, baseURL: `http://localhost:${FRONTEND}` },
  webServer: [
    {
      command: `node e2e-fullstack/fakeClaude.js ${CLAUDE}`,
      url: `http://127.0.0.1:${CLAUDE}`,
      reuseExistingServer: false,
    },
    {
      command: `uv run --locked uvicorn main:app --port ${BACKEND}`,
      cwd: '../backend',
      url: `http://127.0.0.1:${BACKEND}/health`,
      reuseExistingServer: false,
      // These win over backend/.env, so real keys are never used and both AI
      // libraries can only call the stand-in.
      env: {
        ANTHROPIC_API_KEY: 'fake',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${CLAUDE}`,
        OPENAI_API_KEY: '',
        OPENAI_BASE_URL: `http://127.0.0.1:${CLAUDE}`,
        NO_PROXY: '127.0.0.1',
        no_proxy: '127.0.0.1',
      },
    },
    {
      command: `npx vite --port ${FRONTEND} --strictPort`,
      url: `http://localhost:${FRONTEND}`,
      reuseExistingServer: false,
      env: { ALPHASURFACE_BACKEND_PORT: String(BACKEND) },
    },
  ],
})
