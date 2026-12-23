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
    expect(call).toMatchObject({ shapeIds: [stroke.id], mime: 'image/png', autoRespond: true })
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
