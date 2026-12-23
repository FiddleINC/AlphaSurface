import { test, expect } from './fakeBackend'

const LINE = [[300, 300], [420, 330], [520, 300]]

/** Recognition result: one element of `kind` covering the ink that was sent. */
const readAs = (transcript, element) => ({ rect }) => ({
  transcript, intent: 'note', summary: '',
  elements: [{ x: rect.x, y: rect.y, w: rect.w, h: rect.h, text: transcript, ...element }],
})

test.describe('drawing', () => {
  test('opens ready to draw; undo and redo work', async ({ board, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    await board.undo()
    await expect.poll(() => board.types()).toEqual([])
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => board.types()).toEqual(['draw'])
  })

  test('the board survives a reload', async ({ board, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    const [before] = await board.shapes()
    await page.waitForTimeout(1000) // tldraw saves to IndexedDB on a short delay
    await board.open()
    await expect.poll(async () => (await board.shapes()).map(s => s.id)).toEqual([before.id])
  })

  test('shows the name Alpona and still opens boards saved as AlphaSurface', async ({ board, page }) => {
    await page.goto('/')
    await expect(page).toHaveTitle('Alpona Whiteboard')
    await expect(page.getByRole('heading', { name: 'Alpona', exact: true })).toBeVisible()
    await board.open()
    // Saved boards live in the browser under this key; a new one would open an empty board.
    await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name)))
      .toContain('TLDRAW_DOCUMENT_v2alphasurface')
  })

  test('pencil only: a finger pans instead of drawing, a two-finger tap undoes', async ({ board, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    await page.getByRole('button', { name: 'Pencil only: off (finger draws)' }).click()
    await expect(page.getByRole('button', { name: 'Pencil only: on (finger pans)' })).toBeVisible()

    const cdp = await page.context().newCDPSession(page)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    })
    const cameraX = () => page.evaluate(() => window.__alphaEditor.getCamera().x)

    const startX = await cameraX()
    await touch('touchStart', [[400, 450]])
    for (let x = 420; x <= 500; x += 20) await touch('touchMove', [[x, 450]])
    await touch('touchEnd', [])
    await expect.poll(cameraX).toBeGreaterThan(startX + 50)
    expect(await board.types()).toEqual(['draw'])

    await touch('touchStart', [[400, 450], [500, 450]])
    await touch('touchEnd', [])
    await expect.poll(() => board.types()).toEqual([])
  })
})

test.describe('handwriting', () => {
  test('ink is read after a pause and shown when selected', async ({ board, backend, page }) => {
    backend.recognition = readAs('hello world', { kind: 'text' })
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => backend.recognizeCalls.length).toBe(1)

    const [stroke] = await board.shapes()
    const call = backend.recognizeCalls[0]
    expect(call).toMatchObject({ shapeIds: [stroke.id], mime: 'image/png', mode: 'collab' })
    expect(Buffer.from(call.image, 'base64').subarray(1, 4).toString()).toBe('PNG')

    await expect.poll(async () => (await board.shapes())[0].meta.ink?.text).toBe('hello world')
    await page.evaluate(() => { window.__alphaEditor.selectAll() })
    await expect(page.getByText('Reads: hello world')).toBeVisible()

    // The agent sees the transcript, not an anonymous stroke.
    await expect.poll(() => backend.ofType('canvas_snapshot').at(-1)?.payload.blurryShapes)
      .toMatchObject([{ type: 'ink', text: 'hello world' }])
  })

  test('Tidy replaces ink with clean shapes, and one undo brings it back', async ({ board, backend, page }) => {
    backend.recognition = readAs('Start', { kind: 'shape', shape: 'rectangle' })
    await board.open()
    await board.stroke([[300, 300], [500, 300], [500, 420], [300, 420], [300, 305]])
    await expect.poll(() => board.types()).toEqual(['draw'])
    await page.getByRole('button', { name: 'Tidy handwriting into clean shapes' }).click()
    await expect.poll(() => board.types()).toEqual(['geo'])
    expect((await board.shapes())[0].text).toBe('Start')
    await board.undo()
    await expect.poll(() => board.types()).toEqual(['draw'])
  })

  test('a missing Claude key is explained and drawing still works', async ({ board, backend, page }) => {
    backend.recognition = 503
    await board.open()
    await board.stroke(LINE)
    await expect(page.getByText('Add ANTHROPIC_API_KEY to enable ink AI')).toBeVisible()
    await board.stroke([[300, 450], [500, 460]])
    await expect.poll(() => board.types()).toEqual(['draw', 'draw'])
  })
})

test.describe('AI', () => {
  test('Ask AI sends the ink and its transcript, and the reply is captioned', async ({ board, backend, page }) => {
    backend.recognition = readAs('12 x 8 =', { kind: 'math' })
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    await page.getByRole('button', { name: 'Ask AI about the selection' }).click()

    await expect.poll(() => backend.ofType('ink_ask').length).toBe(1)
    const [stroke] = await board.shapes()
    const { payload } = backend.ofType('ink_ask')[0]
    expect(payload).toMatchObject({ shapeIds: [stroke.id], transcript: '12 x 8 =', mime: 'image/png' })
    expect(payload.image.length).toBeGreaterThan(100)

    backend.send('ai_reply', { text: 'That makes 96.', source: 'ask' })
    await expect(page.getByText('That makes 96.')).toBeVisible()
  })

  test('AI actions change the board, and each is its own undo step', async ({ board, backend }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])

    backend.send('add_note', { id: 'shape:n1', x: 100, y: 100, text: 'Idea' })
    backend.send('add_geo', { id: 'shape:g1', x: 500, y: 100, text: 'Plan' })
    backend.send('bind_arrow', { fromShapeId: 'shape:n1', toShapeId: 'shape:g1' })
    await expect.poll(() => board.types()).toEqual(['arrow', 'draw', 'geo', 'note'])

    await board.undo()
    await expect.poll(() => board.types()).toEqual(['draw', 'geo', 'note'])
    await board.undo()
    await expect.poll(() => board.types()).toEqual(['draw', 'note'])
  })

  test('AI ink finishes animating with its full text', async ({ board, backend }) => {
    await board.open()
    backend.send('add_text', { id: 'shape:t1', x: 200, y: 200, text: 'x = 3', animate: true })
    await expect.poll(async () => (await board.shapes())[0]?.text).toBe('x = 3')
  })

  test('malformed and unknown actions are ignored', async ({ board, backend }) => {
    await board.open()
    backend.send('format_disk', { now: true })
    backend.send('delete_shapes', { shapeIds: ['shape:nope'] })
    backend.send('move_shape', { shapeId: 'shape:nope', x: 1, y: 1 })
    backend.send('add_note', { id: 'shape:ok', text: 'still alive' })
    await expect.poll(() => board.types()).toEqual(['note'])
  })
})

test.describe('first run', () => {
  const START = 'Start without voice'

  test('the welcome card shows once, and dismissing it leaves a blank board', async ({ board, page }) => {
    await board.open(START, { firstRun: true })
    const card = page.getByRole('dialog', { name: 'Try an example' })
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Start with a blank board' }).click()
    await expect(card).toBeHidden()
    // Still empty on the next launch, so only the remembered dismissal hides it.
    await board.open(START, { firstRun: true })
    expect(await board.types()).toEqual([])
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    await expect(card).toBeHidden()
  })

  test('an example is written on the board and sent to the AI', async ({ board, backend, page }) => {
    await board.open(START, { firstRun: true })
    await page.getByRole('button', { name: /^Check my work/ }).click()
    await expect.poll(() => backend.ofType('ink_ask').length).toBe(1)
    const [example] = await board.shapes()
    expect(backend.ofType('ink_ask')[0].payload).toMatchObject({
      shapeIds: [example.id], transcript: '3x + 5 = 20\nx = 4', question: 'Check this work.',
    })
  })

  test('the welcome card holds the keyboard, and Escape closes it without changing the tool', async ({ board, page }) => {
    await board.open(START, { firstRun: true })
    const card = page.getByRole('dialog', { name: 'Try an example' })
    const tool = () => page.evaluate(() => window.__alphaEditor.getCurrentToolId())
    await expect(card.getByRole('button', { name: /^Solve a problem/ })).toBeFocused()
    expect(await tool()).toBe('draw')

    // Once round the card and back: nothing on the board behind it takes focus.
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => {
        const el = document.activeElement
        return el === document.body || !!el.closest('dialog')
      })).toBe(true)
    }
    await card.getByRole('button', { name: 'Start with a blank board' }).focus()
    await page.keyboard.press('Shift+Tab') // reached by keyboard, so the ring shows
    await page.keyboard.press('Tab')
    await expect(card.getByRole('button', { name: 'Start with a blank board' })).toHaveCSS('outline-style', 'solid')

    await page.keyboard.press('Escape')
    await expect(card).toBeHidden()
    expect(await tool()).toBe('draw')
    await page.keyboard.press('e') // tldraw's shortcuts work again
    await expect.poll(tool).toBe('eraser')
  })

  test('a mode chosen in the welcome card is used', async ({ board, backend, page }) => {
    await board.open(START, { firstRun: true })
    await page.getByRole('radio', { name: 'Tutor' }).check()
    await expect.poll(() => backend.ofType('set_mode').at(-1)?.payload.mode).toBe('tutor')
  })

  for (const [name, width, height] of [
    ['tablet', 1180, 820], ['tablet upright', 820, 1180], ['phone', 390, 844], ['phone sideways', 844, 390],
  ]) {
    test(`start screen and welcome card fit and are easy to tap: ${name}`, async ({ board, page }) => {
      await page.setViewportSize({ width, height })
      const allFit = async (targets, count) => {
        await expect(targets).toHaveCount(count)
        for (const target of await targets.all()) {
          const box = await target.boundingBox()
          expect(box.height).toBeGreaterThanOrEqual(44)
          expect(box.width).toBeGreaterThanOrEqual(44)
          expect(box.y).toBeGreaterThanOrEqual(0)
          expect(box.y + box.height).toBeLessThanOrEqual(height)
          expect(box.x + box.width).toBeLessThanOrEqual(width)
        }
      }
      await page.goto('/')
      await allFit(page.getByRole('button'), 2)
      // Decoration only, but handwriting cut off at the edge looks broken.
      expect(await page.locator('.page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await board.open(START, { firstRun: true })
      const card = page.getByRole('dialog', { name: 'Try an example' })
      await allFit(card.getByRole('button'), 4)
      await allFit(card.locator('label'), 4)
    })
  }

  test('the error page says the board is safe and reloads the app', async ({ page }) => {
    const module = '**/components/StartScreen.jsx'
    await page.route(module, route => route.fulfill({
      contentType: 'text/javascript', body: 'export function StartScreen() { throw new Error("broken on purpose") }',
    }))
    await page.goto('/')
    await expect(page.getByText('Your board is saved on this device.')).toBeVisible()
    await page.unroute(module)
    await page.getByRole('button', { name: 'Reload' }).click()
    await expect(page.getByRole('button', { name: START })).toBeVisible()
  })
})

test.describe('modes', () => {
  const lastMode = backend => backend.ofType('set_mode').at(-1)?.payload.mode

  test('the chosen mode reaches the backend, applies to handwriting and is remembered', async ({ board, backend, page }) => {
    await board.open()
    await expect.poll(() => lastMode(backend)).toBe('collab')
    await page.getByRole('button', { name: /^AI mode: Collaborator/ }).click()
    await page.getByRole('menuitemradio', { name: /^Tutor/ }).click()
    await expect.poll(() => lastMode(backend)).toBe('tutor')

    await board.stroke(LINE)
    await expect.poll(() => backend.recognizeCalls[0]?.mode).toBe('tutor')

    backend.sent.length = 0
    await board.open()
    await expect.poll(() => lastMode(backend)).toBe('tutor')
  })

  test('a reconnect sends the mode again', async ({ board, backend, page }) => {
    await board.open()
    await page.getByRole('button', { name: /^AI mode:/ }).click()
    await page.getByRole('menuitemradio', { name: /^Quiet/ }).click()
    await expect.poll(() => lastMode(backend)).toBe('quiet')
    backend.sent.length = 0
    await backend.drop()
    await expect.poll(() => lastMode(backend)).toBe('quiet')
  })

  test('auto-answer turned off in an older version becomes Quiet', async ({ board, page }) => {
    await page.goto('/')
    await page.evaluate(() => localStorage.setItem('alpha_surface_ink_prefs', '{"autoRespond":false}'))
    await board.open()
    await expect(page.getByRole('button', { name: /^AI mode: Quiet/ })).toBeVisible()
  })
})

test.describe('Explain my board', () => {
  const explain = page => page.getByRole('button', { name: 'Explain my board: written summary' })

  test('summarizes the board and saves it as Markdown and PDF', async ({ board, backend, page }) => {
    backend.explanation = {
      title: 'Trip plan', overview: 'You planned a trip.', key_points: ['Leave on Friday'],
      open_questions: ['Which train?'], next_steps: ['Book it'], markdown: '# Trip plan\n',
    }
    await board.open()
    backend.send('add_note', { id: 'shape:n1', x: 100, y: 100, text: 'Trip' })
    await expect.poll(() => board.types()).toEqual(['note'])
    await explain(page).click()

    const panel = page.getByRole('dialog', { name: 'Board summary' })
    for (const text of ['Trip plan', 'You planned a trip.', 'Leave on Friday', 'Which train?', 'Book it']) {
      await expect(panel.getByText(text, { exact: true })).toBeVisible()
    }
    expect(backend.explainCalls[0].items).toEqual([{ type: 'note', text: 'Trip', by: 'ai' }])

    for (const [button, file] of [['Markdown', 'trip-plan.md'], ['PDF', 'trip-plan.pdf']]) {
      const download = page.waitForEvent('download')
      await panel.getByRole('button', { name: button }).click()
      expect((await download).suggestedFilename()).toBe(file)
    }
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect(panel).toBeHidden()
  })

  test('an error is shown and can be retried', async ({ board, backend, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    await explain(page).click()
    await expect(page.getByText('Explain needs ANTHROPIC_API_KEY')).toBeVisible()
    backend.explanation = { title: 'Better', overview: 'Worked.', markdown: '# Better' }
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Worked.')).toBeVisible()
  })
})

test.describe('connection', () => {
  test('reconnects after the backend drops', async ({ board, backend, page }) => {
    await board.open()
    const before = backend.connections
    await backend.drop()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
    expect(backend.connections).toBeGreaterThan(before)
  })

  test('without voice access the board still opens and says why', async ({ board, page }) => {
    await board.open('Start with voice')
    await expect(page.getByText(/^Voice unavailable:/)).toBeVisible()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
  })
})
