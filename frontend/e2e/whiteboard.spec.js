import { readFile } from 'node:fs/promises'
import { test, expect } from './fakeBackend'

const SCREENS = [['tablet', 1180, 820], ['tablet upright', 820, 1180], ['phone', 390, 844], ['phone sideways', 844, 390]]
const LINE = [[300, 300], [420, 330], [520, 300]]
const SIGN_IN = 'Sign in with `ant auth login`'
const CHECK_BACKEND = /Check that the backend is running/
const AI_OFFLINE = 'The AI is offline. Your writing is still saved on this device. Reconnecting…'
const BACK_ONLINE = "Reconnected. You're back online."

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

  test('refused Claude access is explained, drawing still works, and reading resumes after a reconnect', async ({ board, backend, page }) => {
    backend.recognition = { status: 503, detail: SIGN_IN }
    await board.open()
    await board.stroke(LINE)
    await expect(page.getByText(SIGN_IN)).toBeVisible()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await board.stroke([[300, 450], [500, 460]])
    await expect.poll(() => board.types()).toEqual(['draw', 'draw'])

    backend.recognition = readAs('hello', { kind: 'text' })
    await backend.drop() // the restart the message asks for
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
    await expect(page.getByText(SIGN_IN)).toBeHidden()
    await board.stroke([[300, 550], [500, 560]])
    await expect.poll(async () => (await board.shapes()).some(s => s.meta.ink?.text === 'hello')).toBe(true)
  })

  test('any other failure says the ink could not be read', async ({ board, backend, page }) => {
    backend.recognition = { status: 502, detail: 'Ink recognition failed' }
    await board.open()
    await board.stroke(LINE)
    await expect(page.getByText('Could not read that ink')).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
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
    ...SCREENS, ['very narrow phone', 320, 740],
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

test.describe('no Claude access', () => {
  const example = page => page.getByRole('button', { name: /^Check my work/ })
  const ask = page => page.getByRole('button', { name: 'Ask AI about the selection' })

  test('an example and Ask AI say how to fix it, and still ask in case it is fixed', async ({ board, backend, page }) => {
    await board.open('Start without voice', { firstRun: true })
    backend.send('ai_status', { status: 'disconnected', detail: SIGN_IN })
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await example(page).click()
    await expect(page.getByText(SIGN_IN)).toBeVisible()
    await expect.poll(() => backend.ofType('ink_ask').length).toBe(1)
    await ask(page).click()
    await expect.poll(() => backend.ofType('ink_ask').length).toBe(2)
    await expect(page.getByText(SIGN_IN)).toBeVisible()
    await expect(page.getByText(CHECK_BACKEND)).toBeHidden()

    backend.send('ai_status', { status: 'idle' })
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
  })

  test('only an unreachable backend asks to check that it is running', async ({ board, backend, page }) => {
    await board.open('Start without voice', { firstRun: true })
    backend.down = true
    await backend.drop()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await example(page).click()
    await expect(page.getByText(CHECK_BACKEND)).toBeVisible()
    await ask(page).click()
    await expect(page.getByText("Can't reach the AI. Check that the backend is running.")).toBeVisible()
    expect(backend.ofType('ink_ask')).toEqual([])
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
    await expect(page.getByText('Claude access is not set up.')).toBeVisible()
    backend.explanation = { title: 'Better', overview: 'Worked.', markdown: '# Better' }
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Worked.')).toBeVisible()
  })
})

test.describe('Save and load canvas', () => {
  const fromMenu = async (page, item) => {
    await page.getByTestId('main-menu.button').click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  const load = async (page, text) => {
    const chooser = page.waitForEvent('filechooser')
    await fromMenu(page, 'Load canvas')
    await (await chooser).setFiles({ name: 'board.tldr', mimeType: 'application/json', buffer: Buffer.from(text) })
  }
  const save = async page => {
    const download = page.waitForEvent('download')
    await fromMenu(page, 'Save canvas')
    return readFile(await (await download).path(), 'utf8')
  }

  test('a saved canvas loads again', async ({ board, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    const [saved] = await board.shapes()
    const file = await save(page)
    await board.stroke([[300, 450], [500, 460]])
    await expect.poll(() => board.types()).toEqual(['draw', 'draw'])
    const before = (await board.shapes()).map(s => s.id)
    const ids = async () => (await board.shapes()).map(s => s.id)
    await load(page, file)
    await expect.poll(ids).toEqual([saved.id])
    // A load is its own undo step.
    await board.undo()
    await expect.poll(ids).toEqual(before)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(ids).toEqual([saved.id])
  })

  test('a canvas with every kind of shape loads onto an empty board', async ({ board, page }) => {
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    // Arrows and text look themselves up on the board, where the file's shapes are not yet.
    const count = await page.evaluate(() => {
      const editor = window.__alphaEditor
      const richText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] }
      const segments = editor.getCurrentPageShapes()[0].props.segments
      const props = { draw: { segments }, highlight: { segments }, arrow: { richText, end: { x: 90, y: 40 } }, geo: { richText }, note: { richText }, text: { richText } }
      const types = Object.keys(editor.shapeUtils).filter(t => t !== 'group' && t !== 'draw')
      editor.createShapes(types.map((type, i) => ({ type, x: 100 * i, y: 100, props: props[type] ?? {} })))
      editor.groupShapes(editor.getCurrentPageShapes().filter(s => ['geo', 'note'].includes(s.type)))
      return editor.getCurrentPageShapes().length
    })
    const file = await save(page)
    await page.evaluate(() => window.__alphaEditor.deleteShapes([...window.__alphaEditor.getCurrentPageShapeIds()]))
    await expect.poll(() => board.types()).toEqual([])
    const messages = []
    page.on('dialog', dialog => { messages.push(dialog.message()); return dialog.accept() })
    await load(page, file)
    await expect.poll(async () => messages.length || (await board.types()).length).toBe(count)
    expect(messages).toEqual([])
  })

  // Each makes a file from a real saved canvas.
  const BAD_FILES = {
    'that is not JSON': saved => saved.slice(0, -20),
    'of unrelated JSON': () => '{"name":"frontend"}',
    'of JSON null': () => 'null',
    'with no pages': saved => {
      const canvas = JSON.parse(saved)
      canvas.document.store = {}
      return JSON.stringify(canvas)
    },
    'with a damaged shape': saved => {
      const canvas = JSON.parse(saved)
      Object.values(canvas.document.store).find(r => r.typeName === 'shape').x = 'oops'
      return JSON.stringify(canvas)
    },
    'with an unknown shape type': saved => {
      const canvas = JSON.parse(saved)
      Object.values(canvas.document.store).find(r => r.typeName === 'shape').type = 'oops'
      return JSON.stringify(canvas)
    },
    'with a corrupted stroke': saved => {
      const canvas = JSON.parse(saved)
      const [segment] = Object.values(canvas.document.store).find(r => r.typeName === 'shape').props.segments
      segment.path = '!' + segment.path.slice(1)
      return JSON.stringify(canvas)
    },
    'with an empty stroke': saved => {
      const canvas = JSON.parse(saved)
      Object.values(canvas.document.store).find(r => r.typeName === 'shape').props.segments = []
      return JSON.stringify(canvas)
    },
    'with a corrupted text box': saved => {
      const canvas = JSON.parse(saved)
      const shape = Object.values(canvas.document.store).find(r => r.typeName === 'shape')
      shape.type = 'text'
      const richText = { type: 'doc', content: [{ type: 'paragrapj' }] }
      shape.props = { richText, color: 'black', size: 'm', font: 'draw', textAlign: 'start', w: 100, scale: 1, autoSize: true }
      return JSON.stringify(canvas)
    },
    'with a shape inside itself': saved => {
      const canvas = JSON.parse(saved)
      const shape = Object.values(canvas.document.store).find(r => r.typeName === 'shape')
      shape.parentId = shape.id
      return JSON.stringify(canvas)
    },
  }
  for (const [name, damage] of Object.entries(BAD_FILES)) {
    test(`a file ${name} shows a message and keeps the board`, async ({ board, page }) => {
      const messages = []
      page.on('dialog', dialog => { messages.push(dialog.message()); return dialog.accept() })
      await board.open()
      await board.stroke(LINE)
      await expect.poll(() => board.types()).toEqual(['draw'])
      const saved = await save(page)
      // Differs from the saved file, so a partly loaded file would show.
      await board.stroke([[300, 450], [500, 460]])
      await expect.poll(() => board.types()).toEqual(['draw', 'draw'])
      const before = await board.shapes()

      await load(page, damage(saved))
      await expect.poll(() => messages).toEqual([expect.stringContaining('Could not load this file')])
      expect(await board.shapes()).toEqual(before)
      // A rejected file must leave no step behind for undo or redo to act on.
      await board.undo()
      await expect.poll(() => board.types()).toEqual(['draw'])
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(() => board.shapes()).toEqual(before)
      await board.stroke([[300, 550], [500, 560]])
      await expect.poll(() => board.types()).toEqual(['draw', 'draw', 'draw'])
      // The browser's saved copy must be unharmed too. Give it time to be written, then open the app again.
      const ids = async () => (await board.shapes()).map(s => s.id).sort()
      const after = await ids()
      await page.waitForTimeout(1000)
      await board.open()
      await expect.poll(ids).toEqual(after)
    })
  }
})

test.describe('board summary', () => {
  const SUMMARY = {
    title: 'Trip plan', overview: 'You planned a trip.', key_points: ['Leave on Friday'],
    open_questions: ['Which train?'], next_steps: ['Book it'], markdown: '# Trip plan',
  }

  test('takes the keyboard, and Escape closes it without changing the tool', async ({ board, backend, page }) => {
    backend.explanation = SUMMARY
    await board.open()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
    const opener = page.getByRole('button', { name: 'Explain my board: written summary' })
    await opener.click()
    const panel = page.getByRole('dialog', { name: 'Board summary' })
    await expect(panel.getByText('You planned a trip.')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused()
    for (const button of await panel.getByRole('button').all()) {
      const { width, height } = await button.boundingBox()
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    }
    await page.keyboard.press('Tab')
    await expect(panel.getByRole('button', { name: 'Copy' })).toHaveCSS('outline-style', 'solid')

    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(opener).toBeFocused()
    expect(await page.evaluate(() => window.__alphaEditor.getCurrentToolId())).toBe('draw')
    await board.undo()
    await expect.poll(() => board.types()).toEqual([])
  })

  test('a tap outside closes it, a tap inside does not', async ({ board, backend, page }) => {
    backend.explanation = SUMMARY
    await board.open()
    await board.stroke(LINE)
    await page.getByRole('button', { name: 'Explain my board: written summary' }).click()
    const panel = page.getByRole('dialog', { name: 'Board summary' })
    await panel.getByText('You planned a trip.').click()
    await expect(panel).toBeVisible()
    await page.mouse.click(5, 400)
    await expect(panel).toBeHidden()
  })
})

test.describe('status bar', () => {
  const bar = page => page.getByRole('group', { name: 'AI status and voice' })
  const startVoice = page => bar(page).getByRole('button', { name: 'Start voice' })

  /** Replace live voice with one that connects at once and records what it is told. */
  const fakeVoice = page => page.route('**/voice/realtimeVoice.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export async function startRealtimeVoice(opts) {
      const voice = window.__voice = { opts, calls: [] }
      const log = name => value => voice.calls.push([name, value])
      return { resolve() {}, speak() {}, mute: log('mute'), setSpeakerMuted: log('speaker'), close() {} }
    }`,
  }))

  for (const [name, width, height] of SCREENS) {
    test(`covers nothing and is easy to tap: ${name}`, async ({ board, page }) => {
      await page.setViewportSize({ width, height })
      await fakeVoice(page)
      const fits = async (buttons) => {
        await expect(bar(page).getByRole('button')).toHaveCount(buttons)
        const box = await bar(page).boundingBox()
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        for (const other of [page.getByRole('toolbar', { name: 'Ink tools' }), page.locator('.tlui-menu-zone')]) {
          const b = await other.boundingBox()
          const apart = b.x >= box.x + box.width || box.x >= b.x + b.width || b.y >= box.y + box.height || box.y >= b.y + b.height
          expect(apart, JSON.stringify([box, b])).toBe(true)
        }
        for (const button of await bar(page).getByRole('button').all()) {
          const b = await button.boundingBox()
          expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44)
        }
      }
      await board.open()
      await fits(1)
      await startVoice(page).click()
      await fits(2)
    })
  }

  test('with voice off nothing claims to be on, and one tap starts voice', async ({ board, page }) => {
    await fakeVoice(page)
    await board.open()
    await expect(bar(page).getByRole('button')).toHaveText(['Start voice'])
    await startVoice(page).click()
    await expect(bar(page).getByRole('button')).toHaveText(['Mic on', 'Sound on'])

    await bar(page).getByRole('button', { name: 'Mic on' }).click()
    await bar(page).getByRole('button', { name: 'Sound on' }).click()
    await expect(bar(page).getByRole('button')).toHaveText(['Mic off', 'Sound off'])
    await bar(page).getByRole('button', { name: 'Mic off' }).click()
    await expect(bar(page).getByRole('button', { name: 'Mic on' })).toBeVisible()
    expect(await page.evaluate(() => window.__voice.calls)).toEqual([['mute', true], ['speaker', true], ['mute', false]])
  })

  test('after the voice call drops, one tap starts a new one with mic and sound on', async ({ board, page }) => {
    await fakeVoice(page)
    await board.open('Start with voice')
    await bar(page).getByRole('button', { name: 'Mic on' }).click()
    await page.evaluate(() => {
      window.__voice.opts.onState('off')
      window.__voice.opts.onDisconnect('Voice disconnected.')
    })
    await expect(page.getByText('Voice disconnected.')).toBeVisible()
    await startVoice(page).click()
    await expect(bar(page).getByRole('button')).toHaveText(['Mic on', 'Sound on'])
  })

  test('a failed start says why, and tapping again retries', async ({ board, backend, page }) => {
    await board.open()
    for (const attempt of [1, 2]) {
      await startVoice(page).click()
      await expect.poll(() => backend.voiceCalls).toBe(attempt)
      await expect(page.getByText(/^Voice unavailable:/)).toBeVisible()
      await expect(startVoice(page)).toBeEnabled()
    }
  })

  test('keyboard focus shows, and nothing moves when reduced motion is on', async ({ board, backend, page }) => {
    await board.open()
    backend.send('ai_status', { status: 'thinking' })
    const icon = bar(page).locator('.state svg')
    await expect(icon).toHaveCSS('animation-name', 'pulse')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(icon).toHaveCSS('animation-name', 'none')

    await page.keyboard.press('Tab') // focus rings show for keyboard users
    await startVoice(page).focus()
    await expect(startVoice(page)).toHaveCSS('outline-style', 'solid')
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

  test('a short drop that recovers by itself shows no message', async ({ board, backend, page }) => {
    await page.clock.install()
    await board.open()
    await backend.drop()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
    await expect(page.getByText(BACK_ONLINE)).toBeHidden()
    await page.clock.fastForward(6000) // past the moment the message would have appeared
    await expect(page.getByText(AI_OFFLINE)).toBeHidden()
  })

  test('a long drop is explained while it lasts, and the return is announced once', async ({ board, backend, page }) => {
    await page.clock.install()
    await board.open()
    backend.down = true
    backend.recognition = { status: 502, detail: 'Bad gateway' }
    await backend.drop()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await expect(page.getByText(AI_OFFLINE)).toBeHidden()
    await page.clock.fastForward(5000)
    await expect(page.getByText(AI_OFFLINE)).toBeVisible()

    // Writing on fails to be read, which must not replace the explanation.
    await board.stroke(LINE)
    await expect.poll(() => backend.recognizeCalls.length).toBeGreaterThan(0)
    await expect(page.getByText(AI_OFFLINE)).toBeVisible()
    await expect(page.getByText('Could not read that ink')).toBeHidden()

    // Failed retries don't announce a return.
    for (let i = 0; i < 3; i++) {
      await page.clock.fastForward(30000)
      await expect(page.getByText(AI_OFFLINE)).toBeVisible()
      await expect(page.getByText(BACK_ONLINE)).toBeHidden()
    }

    backend.down = false
    await page.clock.fastForward(30000)
    await expect(page.getByText(BACK_ONLINE)).toBeVisible()
    await expect(page.getByText(AI_OFFLINE)).toBeHidden()
    await page.clock.fastForward(8000)
    await expect(page.getByText(BACK_ONLINE)).toBeHidden()

    await backend.drop() // a later short drop is quiet again
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()
    await expect(page.getByText(BACK_ONLINE)).toBeHidden()
  })

  test('without voice access the board still opens and says why', async ({ board, page }) => {
    await board.open('Start with voice')
    await expect(page.getByText(/^Voice unavailable:/)).toBeVisible()
    await board.stroke(LINE)
    await expect.poll(() => board.types()).toEqual(['draw'])
  })
})
