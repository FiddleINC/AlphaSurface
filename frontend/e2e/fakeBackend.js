// ── Fake backend for browser tests ────────────────────────────────────────────
// Stands in for backend/main.py: the /ws socket, handwriting recognition and
// the voice key endpoint. Everything else outside localhost is blocked, so a
// test can never reach a real AI service.

import { test as base, expect } from '@playwright/test'

export { expect }

const BLANK_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64')

/** tldraw loads icons, fonts and translations from its CDN; stub them so tests run offline. */
function stubTldrawAsset(route) {
  const { pathname } = new URL(route.request().url())
  const headers = { 'Access-Control-Allow-Origin': '*' }
  if (pathname.endsWith('.svg')) {
    return route.fulfill({
      headers, contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"/>',
    })
  }
  if (pathname.endsWith('.png')) return route.fulfill({ headers, contentType: 'image/png', body: BLANK_PNG })
  if (pathname.endsWith('.json')) return route.fulfill({ headers, json: {} })
  return route.fulfill({ headers, body: '' })
}

/** Block everything outside localhost, so a test can never reach a real AI service. */
export async function blockNetwork(page) {
  await page.route(url => url.hostname !== 'localhost', route => route.abort())
  await page.route('https://cdn.tldraw.com/**', stubTldrawAsset)
}

class FakeBackend {
  sent = []            // messages the app sent over /ws
  recognizeCalls = []  // bodies posted to /api/ink/recognize
  explainCalls = []    // bodies posted to /api/board/explain
  voiceCalls = 0       // requests for a voice key
  connections = 0
  down = false         // true: refuse new /ws connections, like a stopped backend
  // What recognition answers: an object, a function of the request, or { status, detail } for an error.
  recognition = { transcript: '', intent: 'note', summary: '', elements: [] }
  // What "Explain my board" answers: a summary, or { status, detail } for an error.
  explanation = { status: 503, detail: 'Claude access is not set up.' }
  #socket = null

  async install(page) {
    await blockNetwork(page)
    await page.route('**/api/ink/recognize', async route => {
      const body = route.request().postDataJSON()
      this.recognizeCalls.push(body)
      const { status = 200, ...json } = typeof this.recognition === 'function' ? this.recognition(body) : this.recognition
      return route.fulfill({ status, json })
    })
    await page.route('**/api/board/explain', route => {
      this.explainCalls.push(route.request().postDataJSON())
      const { status = 200, ...json } = this.explanation
      return route.fulfill({ status, json })
    })
    await page.route('**/api/voice/session', route => {
      this.voiceCalls += 1
      return route.fulfill({ status: 503, json: { detail: 'Voice needs OPENAI_API_KEY' } })
    })
    await page.routeWebSocket(/\/ws$/, ws => {
      if (this.down) return ws.close()
      this.connections += 1
      this.#socket = ws
      ws.onMessage(text => this.sent.push(JSON.parse(text)))
      this.send('ai_status', { status: 'idle', voice: false })
    })
  }

  /** Send a message to the app, like main.py's broadcast(). */
  send(type, payload = {}) {
    this.#socket.send(JSON.stringify({ type, payload }))
  }

  drop() {
    return this.#socket.close()
  }

  ofType(type) {
    return this.sent.filter(m => m.type === type)
  }
}

export class Board {
  constructor(page) {
    this.page = page
  }

  /**
   * Launch the app. By default as someone who has used it before; pass
   * firstRun to get the welcome card, which covers the board until dismissed.
   */
  async open(button = 'Start without voice', { firstRun = false } = {}) {
    await this.page.goto('/')
    if (!firstRun) {
      await this.page.evaluate(() => {
        const key = 'alpha_surface_ink_prefs'
        const prefs = JSON.parse(localStorage.getItem(key) ?? '{}')
        localStorage.setItem(key, JSON.stringify({ ...prefs, welcomed: true }))
      })
      await this.page.reload() // preferences are read once, at load
    }
    await this.page.getByRole('button', { name: button, exact: true }).click()
    await expect(this.page.getByText('Active', { exact: true })).toBeVisible()
    await this.page.waitForFunction(() => window.__alphaEditor)
  }

  /** Draw one stroke with the mouse through the given screen points. */
  async stroke(points) {
    const { mouse } = this.page
    await mouse.move(...points[0])
    await mouse.down()
    for (const p of points.slice(1)) await mouse.move(...p, { steps: 8 })
    await mouse.up()
  }

  shapes() {
    return this.page.evaluate(() => {
      const editor = window.__alphaEditor
      return editor.getCurrentPageShapes().map(s => ({
        id: s.id, type: s.type, x: s.x, y: s.y, meta: s.meta,
        text: editor.getShapeUtil(s).getText(s) ?? '',
      }))
    })
  }

  async types() {
    return (await this.shapes()).map(s => s.type).sort()
  }

  undo() {
    return this.page.keyboard.press('Control+z')
  }
}

export const test = base.extend({
  backend: async ({ page }, use) => {
    const backend = new FakeBackend()
    await backend.install(page)
    await use(backend)
  },
  // Depends on `backend`, so the fake is always in place before the app loads.
  // Fails the test if the app threw an uncaught error.
  board: async ({ page, backend }, use) => {
    void backend
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await use(new Board(page))
    expect(errors, 'uncaught errors in the app').toEqual([])
  },
})
