// Two real browsers, two accounts, one room.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'

process.env.AUTH_BURST = '1000'
process.env.UNSAFE_LOCAL_RUNNER = '1' // only used when Docker is not running
const { start } = await import('../server.js')

let server, base, dir
test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-e2e-'))
  server = await start(0, dir)
  base = `http://localhost:${server.port}`
})
test.afterAll(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

async function person (browser, name, problems) {
  const context = await browser.newContext({ baseURL: base, acceptDownloads: true })
  const page = await context.newPage()
  page.on('pageerror', e => problems.push(`${name}: ${e.message}`))
  page.on('console', m => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(`${name}: ${m.text()}`)
    if (m.type() === 'warning' && /web worker/i.test(m.text())) problems.push(`${name}: ${m.text()}`)
  })
  // API errors are expected in some steps; a missing page asset never is.
  page.on('response', r => { if (r.status() >= 400 && !new URL(r.url()).pathname.startsWith('/api/')) problems.push(`${name}: ${r.status()} ${r.url()}`) })
  await page.goto('/signup')
  await page.getByLabel('Name').fill(name)
  await page.getByLabel('Email').fill(`${name.toLowerCase()}@example.test`)
  await page.getByLabel(/Password/).fill('test-password-1')
  await page.getByRole('button', { name: 'Sign up' }).click()
  await expect(page.getByRole('heading', { name: 'Your rooms' })).toBeVisible()
  return page
}

const activeText = page => page.evaluate(() => window.__coderoom.editor.editor.getValue())
const terminal = page => page.locator('.term .xterm-rows')
const fileTab = (page, name) => page.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name, exact: true })
const openPanel = (page, name) => page.getByRole('tab', { name }).click()

test('editing, cursors, mouse pointer, files, run, chat, history and roles', async ({ browser }) => {
  const problems = []
  const alice = await person(browser, 'Alice', problems)
  const bob = await person(browser, 'Bob', problems)

  await alice.getByLabel('New room name').fill('Lab 3')
  await alice.getByRole('button', { name: 'Create room' }).click()
  await expect(alice.locator('.monaco-editor .view-lines')).toContainText('Welcome to CodeRoom')
  const invite = await alice.evaluate(async () => {
    const id = location.pathname.split('/').pop()
    const res = await fetch(`/api/rooms/${id}/invite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"role":"editor"}' })
    return (await res.json()).code
  })
  await bob.goto(`/invite/${invite}`)
  await expect(bob.locator('.monaco-editor .view-lines')).toContainText('Welcome to CodeRoom')

  // Presence and editing
  await expect(alice.getByRole('button', { name: 'Follow Bob' }).first()).toBeVisible()
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+End')
  await alice.keyboard.type('// from alice\n')
  await expect(bob.locator('.view-lines')).toContainText('from alice')
  await expect(bob.locator('[class*="yRemoteSelectionHead"]').first()).toBeAttached()
  expect(await bob.evaluate(() => [...document.querySelectorAll('style')].map(s => s.textContent).join())).toContain('content:"Alice"')

  // Per-user undo: Bob's edit survives Alice's undo.
  await bob.locator('.view-lines').click()
  await bob.keyboard.press('Control+Home')
  await bob.keyboard.type('// from bob\n')
  await expect(alice.locator('.view-lines')).toContainText('from bob')
  await alice.keyboard.press('Control+z')
  await expect.poll(() => activeText(alice)).not.toContain('from alice')
  expect(await activeText(alice)).toContain('from bob')
  await alice.keyboard.press('Control+y')
  await expect.poll(() => activeText(bob)).toContain('from alice')

  // Live mouse pointer: appears on the other screen, over the same code, and moves.
  const box = await alice.locator('.editor-host').boundingBox()
  await alice.mouse.move(box.x + 200, box.y + 60)
  await alice.mouse.move(box.x + 220, box.y + 70)
  const pointer = bob.locator('.pointer[data-user="Alice"]')
  await expect(pointer).toBeVisible()
  const theirBox = await bob.locator('.editor-host').boundingBox()
  await expect.poll(async () => Math.abs((await pointer.boundingBox()).x - (theirBox.x + 220))).toBeLessThan(4)
  await expect.poll(async () => Math.abs((await pointer.boundingBox()).y - (theirBox.y + 70))).toBeLessThan(4)
  await alice.mouse.move(box.x + 420, box.y + 200, { steps: 5 })
  await expect.poll(async () => Math.abs((await pointer.boundingBox()).x - (theirBox.x + 420))).toBeLessThan(4)
  // ...and outside the editor, over the explorer.
  await alice.mouse.move(100, 400)
  await expect.poll(async () => Math.abs((await pointer.boundingBox()).x - 100)).toBeLessThan(4)

  // Run: output is shared.
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Enter')
  await expect(terminal(alice)).toContainText('Hello, world!', { timeout: 40000 })
  await expect(terminal(bob)).toContainText('Hello, world!')
  await expect(terminal(bob)).toContainText('Alice ran main.js')

  // Files: create a folder and a Python file, type, run it with input from the other person.
  await alice.getByRole('button', { name: 'New folder', exact: true }).click()
  await alice.getByLabel('Folder name').fill('lab')
  await alice.keyboard.press('Enter')
  await alice.getByRole('button', { name: 'New file', exact: true }).click()
  await alice.getByLabel('File name').fill('ask.py')
  await alice.keyboard.press('Enter')
  await expect(fileTab(alice, 'ask.py')).toBeVisible()
  await alice.locator('.view-lines').click()
  await alice.keyboard.type('name = input("Who? ")\nprint("Hi " + name)')
  const askRow = bob.locator('.tree-item', { hasText: 'ask.py' })
  await askRow.click()
  await expect(bob.locator('.view-lines')).toContainText('print')

  // Drag the file into the folder.
  await askRow.dragTo(bob.locator('.tree-item', { hasText: 'lab' }))
  await expect(alice.locator('.tree-item[title="lab/ask.py"]')).toBeVisible()

  await bob.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(terminal(alice)).toContainText('Who?', { timeout: 40000 })
  await bob.locator('.term').click()
  await bob.keyboard.type('Ada\n')
  await expect(terminal(alice)).toContainText('Hi Ada')
  await expect(terminal(bob)).toContainText('Exited with code 0')

  // Rename and delete
  await alice.locator('.tree-item[title="lab/ask.py"]').press('F2')
  await alice.getByLabel('File name').fill('greet.py')
  await alice.keyboard.press('Enter')
  await expect(fileTab(bob, 'greet.py')).toBeVisible()

  // Chat
  await openPanel(alice, 'Chat')
  await openPanel(bob, 'Chat')
  await alice.getByLabel('Message the room').fill('can you check line 1?')
  await alice.keyboard.press('Enter')
  await expect(bob.locator('.chat')).toContainText('can you check line 1?')

  // Comment pinned to a line stays with that line when text is added above.
  await alice.locator('.tree-item', { hasText: 'main.js' }).click()
  await bob.locator('.tree-item', { hasText: 'main.js' }).click()
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Home')
  await alice.keyboard.press('ArrowDown')
  await alice.keyboard.press('Control+Alt+m')
  await alice.getByLabel('Comment on this line').fill('explain this')
  await alice.keyboard.press('Enter')
  await openPanel(bob, 'Comments')
  await expect(bob.locator('.comments')).toContainText('explain this')
  const before = await bob.locator('.thread .link').textContent()
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Home')
  await alice.keyboard.type('\n')
  expect(before).toContain('main.js:2')
  await expect(bob.locator('.thread .link')).toHaveText(/main\.js:3$/)
  await expect(bob.locator('.comment-mark')).toHaveCount(1)
  // Find widget icons come from the codicon font; it must load.
  await bob.locator('.view-lines').click()
  await bob.keyboard.press('Control+f')
  await expect(bob.locator('.find-widget .codicon').first()).toBeVisible()
  expect(await bob.evaluate(async () => (await document.fonts.load('16px codicon')).length)).toBeGreaterThan(0)
  await bob.keyboard.press('Escape')

  // Follow: Bob jumps to the file Alice is in.
  await openPanel(bob, 'People')
  await alice.locator('.tree-item', { hasText: 'greet.py' }).click()
  await bob.getByRole('button', { name: 'Follow Alice' }).first().click()
  await expect(fileTab(bob, 'greet.py')).toHaveAttribute('aria-current', 'page')
  await alice.locator('.tree-item', { hasText: 'main.js' }).click()
  await expect(fileTab(bob, 'main.js')).toHaveAttribute('aria-current', 'page')

  // History: save, change, restore.
  await openPanel(alice, 'History')
  const saved = await activeText(alice)
  await alice.getByLabel('Version name').fill('before experiment')
  await alice.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(alice.locator('.timeline')).toContainText('before experiment')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Home')
  await alice.keyboard.type('BROKEN ')
  await expect.poll(() => activeText(bob)).toContain('BROKEN')
  await alice.locator('.timeline li', { hasText: 'before experiment' }).getByRole('button', { name: 'Restore' }).click()
  await alice.locator('dialog').getByRole('button', { name: 'Restore' }).click()
  await expect.poll(() => activeText(bob)).toBe(saved)

  // Offline edits merge on reconnect.
  await bob.evaluate(() => window.__coderoom.provider.disconnect())
  await bob.locator('.view-lines').click()
  await bob.keyboard.press('Control+End')
  await bob.keyboard.type('// typed offline')
  await alice.locator('.view-lines').click()
  await alice.keyboard.press('Control+Home')
  await alice.keyboard.type('// typed online\n')
  await bob.evaluate(() => window.__coderoom.provider.connect())
  await expect.poll(() => activeText(alice)).toContain('typed offline')
  await expect.poll(() => activeText(bob)).toContain('typed online')

  // Zip download
  const [download] = await Promise.all([alice.waitForEvent('download'), alice.getByRole('button', { name: 'Download as zip' }).click()])
  const zip = unzipSync(fs.readFileSync(await download.path()))
  expect(Object.keys(zip)).toContain('lab/greet.py')
  expect(strFromU8(zip['main.js'])).toContain('typed offline')

  // Voice: a WebRTC connection is set up between the two.
  // Viewer role: the editor turns read-only. Then remove Bob.
  await openPanel(alice, 'People')
  await alice.getByLabel('Role of Bob').selectOption('viewer')
  await expect(bob.locator('.status')).toContainText('viewer')
  const untouched = await activeText(alice)
  await bob.locator('.view-lines').click()
  await bob.keyboard.type('nope')
  expect(await activeText(bob)).toBe(untouched)
  await alice.getByRole('button', { name: 'Remove Bob' }).click()
  await alice.locator('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(bob.getByRole('heading', { name: 'Your rooms' })).toBeVisible()

  expect(problems).toEqual([])
})

test('voice chat connects two people', async ({ browser }) => {
  const problems = []
  const carol = await person(browser, 'Carol', problems)
  const dan = await person(browser, 'Dan', problems)
  await carol.getByLabel('New room name').fill('Call')
  await carol.getByRole('button', { name: 'Create room' }).click()
  await expect(carol.locator('.monaco-editor')).toBeVisible()
  const code = await carol.evaluate(async () => (await (await fetch(`/api/rooms/${location.pathname.split('/').pop()}/invite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).code)
  await dan.goto(`/invite/${code}`)
  await expect(dan.locator('.monaco-editor')).toBeVisible()
  for (const page of [carol, dan]) {
    await page.context().grantPermissions(['microphone'])
    await page.evaluate(() => {
      // A silent generated track stands in for a microphone, which test machines may not have.
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext()
        const out = audio.createMediaStreamDestination()
        audio.createOscillator().connect(out)
        return out.stream
      }
    })
    await page.getByRole('button', { name: 'Join voice' }).click()
  }
  for (const page of [carol, dan]) await expect.poll(() => page.locator('audio').evaluateAll(els => els.filter(a => a.srcObject?.getAudioTracks().length).length), { timeout: 20000 }).toBe(1)
  expect(problems).toEqual([])
})

test('pages, errors and the 404', async ({ browser }) => {
  const problems = []
  const context = await browser.newContext({ baseURL: base })
  const page = await context.newPage()
  page.on('pageerror', e => problems.push(e.message))
  expect((await page.goto('/nowhere')).status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/login/)
  await page.getByLabel('Email').fill('nobody@example.test')
  await page.getByLabel('Password').fill('wrong-password')
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password.')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await page.getByLabel('Email').fill('nobody@example.test')
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  expect(problems).toEqual([])
})

test('pages meet WCAG AA in both themes', async ({ browser }) => {
  const erin = await person(browser, 'Erin', [])
  await erin.getByLabel('New room name').fill('Access')
  await erin.getByRole('button', { name: 'Create room' }).click()
  await expect(erin.locator('.monaco-editor .view-lines')).toContainText('Welcome')
  const room = new URL(erin.url()).pathname
  const found = []
  for (const theme of ['dark', 'light']) {
    for (const route of ['/', '/dashboard', '/settings', '/forgot', room]) {
      await erin.goto(route)
      await erin.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await erin.waitForSelector(route === room ? '.monaco-editor' : 'main')
      await erin.waitForTimeout(300)
      // Monaco's and xterm's own internals are not ours to change.
      const { violations } = await new AxeBuilder({ page: erin }).withTags(['wcag2a', 'wcag2aa']).exclude('.monaco-editor').exclude('.xterm').analyze()
      for (const v of violations) found.push(`${theme} ${route === room ? '/room' : route} ${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`)
    }
  }
  // Every view, panel and dialog of the room.
  const scan = async label => {
    const { violations } = await new AxeBuilder({ page: erin }).withTags(['wcag2a', 'wcag2aa']).exclude('.monaco-editor').exclude('.xterm').exclude('iframe').analyze()
    for (const v of violations) found.push(`${label} ${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`)
  }
  await erin.goto(room)
  await erin.waitForSelector('.monaco-editor')
  for (const theme of ['dark', 'light']) {
    await erin.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
    for (const view of ['Search', 'Source control', 'Run and debug', 'Extensions']) {
      await erin.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view }).click()
      await erin.waitForTimeout(300)
      await scan(`${theme} view ${view}`)
    }
    for (const tab of ['Chat', 'Comments', 'History', 'AI', 'Preview']) {
      await erin.getByRole('tab', { name: tab }).click()
      await scan(`${theme} panel ${tab}`)
    }
    await erin.getByRole('tab', { name: /Problems/ }).click()
    await scan(`${theme} problems`)
    await erin.getByRole('button', { name: 'Command palette' }).click()
    await scan(`${theme} palette`)
    await erin.keyboard.press('Escape')
    await erin.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Settings' }).click()
    await scan(`${theme} settings`)
    await erin.keyboard.press('Escape')
    await erin.locator('.monaco-editor').first().click()
    await erin.keyboard.press('Control+Alt+K')
    await scan(`${theme} shortcuts`)
    await erin.keyboard.press('Escape')
  }
  expect(found).toEqual([])
})
