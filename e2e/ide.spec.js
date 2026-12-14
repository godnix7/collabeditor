// The IDE features, each checked with two real browsers in one room.
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.AUTH_BURST = '1000'
process.env.UNSAFE_LOCAL_RUNNER = '1' // only used when Docker is not running
const { start } = await import('../server.js')

let server, base, dir, count = 0
test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-ide-'))
  server = await start(0, dir)
  base = `http://localhost:${server.port}`
})
test.afterAll(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

async function person (browser, name, problems) {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  if (process.env.WS_DEBUG) page.on('websocket', ws => { let n = 0; ws.on('framesent', () => n++); ws.on('close', () => console.log(name, 'WS CLOSED', ws.url().split('/').slice(3, 4).join(), 'after sending', n)); setInterval(() => { if (n) console.log(name, ws.url().split('/')[3], 'sent', n) }, 2000).unref() })
  page.on('pageerror', e => problems.push(`${name}: ${e.message}`))
  page.on('console', m => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && problems.push(`${name}: ${m.text()}`))
  page.on('response', r => { if (r.status() >= 400 && !/\/(api|preview)\//.test(new URL(r.url()).pathname)) problems.push(`${name}: ${r.status()} ${r.url()}`) })
  const res = await context.request.post('/api/signup', { data: { name, email: `${name.toLowerCase()}${++count}@example.test`, password: 'test-password-1' } })
  expect(res.ok()).toBeTruthy()
  return page
}

// Two editors in a fresh room, both looking at main.js.
async function pair (browser, problems) {
  const alice = await person(browser, 'Alice', problems)
  const bob = await person(browser, 'Bob', problems)
  const { id } = await (await alice.context().request.post('/api/rooms', { data: { name: 'IDE' } })).json()
  const { code } = await (await alice.context().request.post(`/api/rooms/${id}/invite`, { data: { role: 'editor' } })).json()
  await bob.context().request.post('/api/join', { data: { code } })
  for (const page of [alice, bob]) {
    await page.goto(`/room/${id}`)
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('Welcome')
  }
  return { alice, bob }
}

const value = page => page.evaluate(() => window.__coderoom.editor.editor.getValue())
const setFile = (page, text) => page.evaluate(t => window.__coderoom.editor.editor.getModel().setValue(t), text)
const newFile = async (page, name) => {
  await page.getByRole('button', { name: 'New file', exact: true }).click()
  await page.getByLabel('File name').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page')
}
const openFile = (page, name) => page.locator('.tree-item', { hasText: name }).first().click()
const palette = async (page, command) => {
  await page.locator('.monaco-editor').first().click()
  await page.keyboard.press('Control+Shift+P')
  await page.getByLabel('Command or file name').fill(`>${command}`)
  await page.keyboard.press('Enter')
}
const terminal = page => page.locator('.term .xterm-rows')

test('command palette, split editors and search with replace', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)

  await palette(alice, 'Split editor')
  await expect(alice.locator('.group')).toHaveCount(2)
  await expect(bob.locator('.group')).toHaveCount(1)
  // The same file in both groups: typing in the right one shows in the left one and for Bob.
  await alice.locator('.group').nth(1).locator('.view-lines').click()
  await alice.keyboard.press('Control+Home')
  await alice.keyboard.type('// split edit\n')
  await expect(alice.locator('.group').nth(0).locator('.view-lines')).toContainText('split edit')
  await expect(bob.locator('.view-lines')).toContainText('split edit')
  await alice.getByRole('button', { name: 'Close this group' }).click()
  await expect(alice.locator('.group')).toHaveCount(1)

  await bob.getByRole('button', { name: 'Search', exact: true }).first().click()
  await bob.getByLabel('Search in all files').fill('world')
  await expect(bob.locator('.search-summary')).toHaveText('1 result in 1 file')
  await bob.getByLabel('Replace with').fill('there')
  await bob.getByRole('button', { name: 'Replace all' }).click()
  await expect.poll(() => value(alice)).toContain("const name = 'there'")
  await expect(bob.locator('.search-summary')).toHaveText('No results')
  await bob.getByLabel('Search in all files').fill('there')
  await bob.locator('.result').first().click()
  await expect(bob.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name: 'main.js', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(problems).toEqual([])
})

test('problems panel: a syntax error typed by one person shows for both', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await newFile(alice, 'broken.py')
  await alice.locator('.view-lines').click()
  await alice.keyboard.type('x = 1\nif x\n')
  await bob.getByRole('tab', { name: /Problems/ }).click()
  await expect(bob.locator('.bottom-body').filter({ hasText: 'broken.py' })).toBeVisible({ timeout: 20000 })
  await expect(bob.locator('.bottom-body .result').first()).toContainText('[2,')
  await expect(alice.locator('.squiggly-error').first()).toBeAttached()
  await expect(bob.locator('.status-item').filter({ hasText: /^1/ }).first()).toBeVisible()
  // Fixing it clears the problem for everyone.
  await setFile(alice, 'x = 1\nif x:\n    print(x)\n')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+End')
  await alice.keyboard.type('\n')
  await expect(bob.locator('.bottom-body').getByText('No problems')).toBeVisible({ timeout: 20000 })
  expect(problems).toEqual([])
})

test('debugger: breakpoint, variables, step and continue, seen by both', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await newFile(alice, 'calc.py')
  await setFile(alice, 'a = 2\nb = a * 3\nprint("result", b)\n')
  await alice.evaluate(() => { const e = window.__coderoom.editor.editor; e.setPosition({ lineNumber: 2, column: 1 }); e.focus() })
  await alice.keyboard.press('F9')
  await expect(alice.locator('.bp-glyph')).toHaveCount(1)
  await openFile(bob, 'calc.py')
  await expect(bob.locator('.bp-glyph')).toHaveCount(1) // breakpoints are shared

  await alice.keyboard.press('F5')
  await bob.getByRole('button', { name: 'Run and debug' }).click()
  await expect(bob.locator('.debug-state')).toHaveText(/Paused at calc\.py:2/, { timeout: 30000 })
  await expect(bob.locator('.vars')).toContainText('a')
  await expect(bob.locator('.vars dd').first()).toHaveText('2')
  await expect(alice.locator('.debug-line')).toBeAttached()
  await bob.getByRole('button', { name: 'Step over' }).click()
  await expect(bob.locator('.debug-state')).toHaveText(/calc\.py:3/)
  await expect(bob.locator('.vars')).toContainText('6')
  await alice.getByRole('button', { name: 'Run and debug' }).click()
  await alice.getByRole('button', { name: 'Continue' }).click()
  await expect(terminal(bob)).toContainText('result 6', { timeout: 20000 })
  await expect(terminal(alice)).toContainText('Exited with code 0')
  await expect(alice.locator('.debug-line')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('git: init, stage, commit, history and diff, shared by the room', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await alice.getByRole('button', { name: 'Source control' }).click()
  await alice.getByRole('button', { name: 'Initialize repository' }).click()
  await expect(alice.locator('.change-name', { hasText: 'main.js' })).toBeVisible()
  await alice.getByRole('button', { name: 'Stage all' }).click()
  await expect(alice.locator('.scm-section').first().locator('.change')).toHaveCount(1)
  await alice.getByLabel('Commit message').fill('Start the project')
  await alice.getByRole('button', { name: 'Commit', exact: true }).click()
  await expect(alice.locator('.commits')).toContainText('Start the project')

  await bob.getByRole('button', { name: 'Source control' }).click()
  await expect(bob.locator('.commits')).toContainText('Start the project')
  await expect(bob.locator('.status-item').filter({ hasText: 'main' })).toBeVisible()
  await bob.locator('.view-lines').click()
  await bob.keyboard.press('Control+End')
  await bob.keyboard.type('// changed by Bob')
  await expect(alice.locator('.change-name', { hasText: 'main.js' })).toBeVisible({ timeout: 15000 })
  await bob.locator('.change-name', { hasText: 'main.js' }).click()
  await expect(bob.getByRole('dialog', { name: 'main.js' }).locator('.monaco-diff-editor')).toBeVisible()
  await bob.keyboard.press('Escape')
  await bob.getByRole('button', { name: /Branch: main/ }).click()
  await bob.getByRole('menuitem', { name: 'Create new branch' }).click()
  await bob.getByRole('textbox', { name: 'New branch' }).fill('feature')
  await bob.getByRole('button', { name: 'Create and switch' }).click()
  await expect(alice.locator('.branch-btn')).toHaveText(/feature/, { timeout: 15000 })
  expect(problems).toEqual([])
})

test('AI assistant in stub mode: chat, fix with review, inline completion', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await alice.getByRole('tab', { name: 'AI' }).click()
  await expect(alice.locator('.ai-head .badge')).toHaveText('Stub mode')
  await alice.getByLabel('Ask the assistant').fill('What does this file do?')
  await alice.keyboard.press('Enter')
  await expect(alice.locator('.ai-log li.assistant')).toContainText('main.js')
  await expect(alice.locator('.ai-log li.assistant')).toContainText('Stub mode')

  // Fix: the suggestion is reviewed, applied as Alice's edit, and reaches Bob.
  await newFile(alice, 'messy.cpp')
  await setFile(alice, 'int main() {\nreturn 0;\n}\n')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Alt+F')
  await alice.getByRole('button', { name: 'Review and apply' }).click()
  await alice.getByRole('button', { name: 'Apply to file' }).click()
  await openFile(bob, 'messy.cpp')
  await expect.poll(() => value(bob)).toBe('int main() {\n  return 0;\n}\n')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Z')
  await expect.poll(() => value(bob)).toBe('int main() {\nreturn 0;\n}\n')

  // Inline completion: ghost text, accepted with Tab.
  await newFile(alice, 'loop.js')
  await alice.locator('.view-lines').click()
  await alice.keyboard.type('for (')
  await expect(alice.locator('.ghost-text-decoration, .ghost-text').first()).toBeVisible({ timeout: 10000 })
  await alice.keyboard.press('Tab')
  await expect.poll(() => value(alice)).toContain('for (let i = 0; i < 10; i++)')
  expect(problems).toEqual([])
})

test('extensions: live preview updates for the other person; enable and disable', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await newFile(alice, 'index.html')
  await setFile(alice, '<h1>Hello preview</h1>')
  await bob.getByRole('tab', { name: 'Preview' }).click()
  const frame = bob.frameLocator('iframe[title="Live preview"]')
  await expect(frame.locator('h1')).toHaveText('Hello preview', { timeout: 15000 })
  await setFile(alice, '<h1>Changed by Alice</h1>')
  await expect(frame.locator('h1')).toHaveText('Changed by Alice', { timeout: 15000 })

  await alice.getByRole('button', { name: 'Extensions' }).click()
  await alice.getByRole('button', { name: 'Enable Word count' }).click()
  await expect(alice.locator('.ext-items')).toContainText('words')
  await alice.getByRole('button', { name: 'Disable Word count' }).click()
  await expect(alice.locator('.ext-items')).not.toContainText('words')
  await alice.getByRole('button', { name: 'Disable Live preview' }).click()
  await expect(alice.getByRole('tab', { name: 'Preview' })).toHaveCount(0)
  expect(problems).toEqual([])
})

test('keyboard shortcut editor and settings apply immediately and persist', async ({ browser }) => {
  const problems = []
  const { alice, bob } = await pair(browser, problems)
  await palette(alice, 'Keyboard shortcuts')
  await alice.getByLabel('Search shortcuts').fill('Run the open file')
  await alice.getByRole('button', { name: 'Change shortcut for Run the open file' }).click()
  await alice.keyboard.press('Control+Alt+R')
  await expect(alice.locator('.keytable')).toContainText('Ctrl+Alt+R')
  await alice.keyboard.press('Escape')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Alt+R')
  await expect(terminal(bob)).toContainText('Alice ran main.js', { timeout: 30000 })

  await alice.keyboard.press('Control+,')
  await alice.getByRole('dialog', { name: 'Settings' }).getByLabel('Font size').selectOption('18')
  await expect.poll(() => alice.evaluate(() => window.__coderoom.editor.editor.getRawOptions().fontSize)).toBe(18)
  await alice.reload()
  await expect(alice.locator('.monaco-editor').first()).toBeVisible()
  await expect.poll(() => alice.evaluate(() => window.__coderoom.editor.editor.getRawOptions().fontSize)).toBe(18)
  expect(await alice.evaluate(() => window.__coderoom.commands.keyFor('run.start'))).toBe('Ctrl+Alt+R')
  expect(problems).toEqual([])
})

test('starter templates and uploading files from the computer', async ({ browser }) => {
  const problems = []
  const alice = await person(browser, 'Alice', problems)
  const bob = await person(browser, 'Bob', problems)
  await alice.goto('/dashboard')
  await alice.getByLabel('New room name').fill('Web lab')
  await alice.getByLabel('Starter project').selectOption('web')
  await alice.getByRole('button', { name: 'Create room' }).click()
  await expect(alice.locator('.tree-item', { hasText: 'index.html' })).toBeVisible()
  await expect(alice.locator('.tree-item', { hasText: 'main.js' })).toHaveCount(0)
  const id = new URL(alice.url()).pathname.split('/').pop()
  const { code } = await (await alice.context().request.post(`/api/rooms/${id}/invite`, { data: { role: 'editor' } })).json()
  await bob.goto(`/invite/${code}`)
  await expect(bob.locator('.tree-item', { hasText: 'script.js' })).toBeVisible()
  await bob.getByRole('tab', { name: 'Preview' }).click()
  await bob.frameLocator('iframe[title="Live preview"]').getByRole('button', { name: 'Clicked 0 times' }).click()
  await expect(bob.frameLocator('iframe[title="Live preview"]').getByRole('button')).toHaveText('Clicked 1 times')

  await alice.locator('input[type=file]').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Remember the viva on Monday\n') },
    { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71, 0, 0]) },
  ])
  await expect(alice.locator('.toast.err')).toContainText('photo.png')
  await expect(bob.locator('.tree-item', { hasText: 'notes.txt' })).toBeVisible()
  await expect(bob.locator('.tree-item', { hasText: 'photo.png' })).toHaveCount(0)
  await bob.locator('.tree-item', { hasText: 'notes.txt' }).click()
  await expect.poll(() => value(bob)).toBe('Remember the viva on Monday\n')
  // The test expects the error toast for the image, so it is not counted as a problem.
  expect(problems).toEqual([])
})
