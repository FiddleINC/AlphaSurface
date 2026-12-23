import { test, expect } from '@playwright/test'
import { Board, blockNetwork } from '../e2e/fakeBackend'

let board

test.beforeEach(async ({ page }) => {
  await blockNetwork(page)
  board = new Board(page)
})

test('"Solve a problem" puts the AI\'s answer on the board', async ({ page }) => {
  await board.open('Start without voice', { firstRun: true })
  await page.getByRole('button', { name: /^Solve a problem/ }).click()
  await expect.poll(async () => (await board.shapes()).map(s => s.text)).toEqual(['12 × 8 =', '96'])
  await expect(page.getByText("It's 96.")).toBeVisible()
})

test('a drawn stroke is read and its text is stored on the stroke', async () => {
  await board.open()
  await board.stroke([[300, 300], [420, 330], [520, 300]])
  await expect.poll(async () => (await board.shapes())[0]?.meta.ink?.text).toBe('hello world')
})
