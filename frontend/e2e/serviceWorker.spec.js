import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'

// The app registers public/sw.js in production builds only, so this test serves
// the real file from a tiny server whose pages it can break on demand.
test('a server error page never replaces the offline copy of the app', async ({ page, context }) => {
  const sw = await readFile(new URL('../public/sw.js', import.meta.url))
  let answer = { status: 200, body: 'first app' }
  const server = createServer((req, res) => {
    if (req.url === '/sw.js') return res.setHeader('Content-Type', 'text/javascript').end(sw)
    res.writeHead(answer.status, { 'Content-Type': 'text/html' }).end(answer.body)
  })
  await new Promise(resolve => server.listen(0, 'localhost', resolve))
  const url = `http://localhost:${server.address().port}/`
  const body = page.locator('body')
  const savedCopy = () => page.evaluate(async () => (await caches.match('/')).text())

  try {
    await page.goto(url)
    await page.evaluate(async () => {
      const controlled = new Promise(resolve =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }))
      await navigator.serviceWorker.register('/sw.js')
      await controlled
    })

    // A good page still updates the saved copy.
    answer = { status: 200, body: 'second app' }
    await page.goto(url)
    await expect.poll(savedCopy).toBe('second app')

    // An error page is shown while online, but not saved.
    answer = { status: 500, body: 'server error' }
    await page.goto(url)
    await expect(body).toHaveText('server error')
    await page.waitForTimeout(500) // the worker saves after it answers

    await context.setOffline(true)
    await page.goto(url)
    await expect(body).toHaveText('second app')
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
