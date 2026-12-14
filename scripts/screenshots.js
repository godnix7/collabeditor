// Screenshots of every page, desktop and mobile, with demo data. Also writes the homepage hero image.
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.AUTH_BURST = '1000'
process.env.UNSAFE_LOCAL_RUNNER = '1'
const { start } = await import('../server.js')
const { addNode, readTree, textOf, replaceText } = await import('../shared/tree.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-shots-'))
const server = await start(0, dir)
const base = `http://localhost:${server.port}`
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' })
const out = 'docs/screens'
fs.mkdirSync(out, { recursive: true })
const overflow = []

const shot = async (page, name) => {
  await page.waitForTimeout(400)
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) overflow.push(name)
  await page.screenshot({ path: `${out}/${name}.png` })
}

async function person (name, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ baseURL: base, viewport })
  const page = await context.newPage()
  page.on('pageerror', e => console.log(name, e.stack))
  const res = await context.request.post('/api/signup', { data: { name, email: `${name.split(' ')[0].toLowerCase()}@example.test`, password: 'demo-password-1' } })
  if (!res.ok()) await context.request.post('/api/login', { data: { email: `${name.split(' ')[0].toLowerCase()}@example.test`, password: 'demo-password-1' } })
  return page
}

const asha = await person('Asha Rao')
const vikram = await person('Vikram Shah')
const post = async (page, route, data) => (await page.context().request.post(`/api/${route}`, { data })).json()
const { id } = await post(asha, 'rooms', { name: 'Data structures lab' })
await post(asha, 'rooms', { name: 'Interview practice' })
await post(asha, 'rooms', { name: 'Operating systems' })
const { code } = await post(asha, `rooms/${id}/invite`, { role: 'editor' })
await post(vikram, 'join', { code })

await asha.goto(`/room/${id}`)
await vikram.goto(`/room/${id}`)
await asha.waitForSelector('.monaco-editor')
await vikram.waitForSelector('.monaco-editor')

// A small project to show.
await asha.evaluate(async () => { window.demo = true })
const project = {
  'main.js': `// Breadth-first search over a small road map.
const { Queue } = require('./lib/queue')

const roads = {
  Belagavi: ['Hubballi', 'Kolhapur'],
  Hubballi: ['Belagavi', 'Davangere'],
  Kolhapur: ['Belagavi', 'Pune'],
  Davangere: ['Hubballi', 'Bengaluru'],
  Pune: ['Kolhapur'],
  Bengaluru: ['Davangere'],
}

function shortestPath (from, to) {
  const queue = new Queue([[from]])
  const seen = new Set([from])
  while (queue.size > 0) {
    const route = queue.shift()
    const city = route.at(-1)
    if (city === to) return route
    for (const next of roads[city]) {
      if (seen.has(next)) continue
      seen.add(next)
      queue.push([...route, next])
    }
  }
  return null
}

console.log(shortestPath('Pune', 'Bengaluru').join(' -> '))
`,
  'queue.js': `class Queue {
  constructor (items = []) { this.items = items }
  push (item) { this.items.push(item) }
  shift () { return this.items.shift() }
  get size () { return this.items.length }
}

module.exports = { Queue }
`,
  'README.md': '# Road map\n\nRun main.js to print the shortest route.\n',
}
const main = await asha.evaluate(() => [...window.__coderoom.doc.getMap('files').keys()][0])
await asha.getByRole('button', { name: 'New folder', exact: true }).click()
await asha.getByLabel('Folder name').fill('lib')
await asha.keyboard.press('Enter')
await asha.locator('.tree-item[title="lib"]').click({ button: 'right' })
await asha.getByRole('menuitem', { name: 'New file' }).click()
await asha.getByLabel('File name').fill('queue.js')
await asha.keyboard.press('Enter')
await asha.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name: 'queue.js', exact: true }).waitFor()
await asha.evaluate(text => window.__coderoom.editor.editor.getModel().setValue(text), project['queue.js'])
await asha.getByRole('button', { name: 'New file', exact: true }).click()
await asha.getByLabel('File name').fill('README.md')
await asha.keyboard.press('Enter')
await asha.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name: 'README.md', exact: true }).waitFor()
await asha.evaluate(text => window.__coderoom.editor.editor.getModel().setValue(text), project['README.md'])
for (const page of [asha, vikram]) await page.locator('.tree-item', { hasText: 'main.js' }).click()
await asha.evaluate(text => window.__coderoom.editor.editor.getModel().setValue(text), project['main.js'])
await vikram.waitForFunction(() => window.__coderoom.editor.editor.getValue().includes('shortestPath'))

// Chat, a comment, a run, a saved version.
await vikram.getByRole('tab', { name: 'Chat' }).click()
await vikram.getByLabel('Message the room').fill('I pushed the queue into lib/. Does the route look right?')
await vikram.keyboard.press('Enter')
await asha.getByRole('tab', { name: 'Chat' }).click()
await asha.getByLabel('Message the room').fill('Running it now.')
await asha.keyboard.press('Enter')
await asha.evaluate(() => { const e = window.__coderoom.editor.editor; e.setPosition({ lineNumber: 17, column: 1 }); e.focus() })
await asha.keyboard.press('Control+Alt+m')
await asha.getByLabel('Comment on this line').fill('shift() is O(n). Fine for this size.')
await asha.keyboard.press('Enter')
await asha.keyboard.press('Control+s') // saves a version, wherever focus is
await asha.evaluate(() => { window.__coderoom.editor.editor.setPosition({ lineNumber: 1, column: 1 }); window.__coderoom.editor.editor.focus() })
await asha.keyboard.press('Control+Enter')
await asha.locator('.term .xterm-rows').getByText('Pune ->').waitFor({ timeout: 40000 })
await asha.getByRole('tab', { name: 'People' }).click()
await vikram.evaluate(() => { const e = window.__coderoom.editor.editor; e.focus(); e.setSelection({ startLineNumber: 14, startColumn: 9, endLineNumber: 14, endColumn: 14 }) })
const box = await vikram.locator('.editor-host').boundingBox()
await vikram.mouse.move(box.x + 430, box.y + 420)
await vikram.mouse.move(box.x + 440, box.y + 430)
await asha.locator('.pointer').waitFor()

await asha.waitForTimeout(5500) // let toasts clear
for (const theme of ['dark', 'light']) {
  await asha.evaluate(t => { if (document.documentElement.dataset.theme !== t) document.querySelector('[aria-label="Switch theme"]').click() }, theme)
  await asha.waitForTimeout(600)
  await asha.screenshot({ path: `public/img/editor-${theme}.png` })
  await shot(asha, `room-${theme}`)
}
await asha.evaluate(() => document.querySelector('[aria-label="Switch theme"]').click())
for (const name of ['Chat', 'Comments', 'History']) {
  await asha.getByRole('tab', { name }).click()
  await shot(asha, `room-${name.toLowerCase()}`)
}

// ---------- The IDE features ----------
const view = name => asha.getByRole('navigation', { name: 'Views' }).getByRole('button', { name, exact: true }).click()
const editorFocus = async (line = 1) => asha.evaluate(l => { const e = window.__coderoom.editor.editor; e.setPosition({ lineNumber: l, column: 1 }); e.focus() }, line)
const quiet = () => asha.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()))

// Source control: a first commit, then a change in progress.
await view('Source control')
await asha.getByRole('button', { name: 'Initialize repository' }).click()
await asha.getByRole('button', { name: 'Stage all' }).click()
await asha.getByLabel('Commit message').fill('Add the route finder')
await asha.getByRole('button', { name: 'Commit', exact: true }).click()
await asha.locator('.commits').getByText('Add the route finder').waitFor()
await vikram.evaluate(() => { const m = window.__coderoom.editor.editor.getModel(); m.applyEdits([{ range: { startLineNumber: 10, startColumn: 1, endLineNumber: 10, endColumn: 1 }, text: "  Mangaluru: ['Hubballi'],\n" }]) })
await asha.locator('.change-name', { hasText: 'main.js' }).waitFor({ timeout: 15000 })
await quiet()
await shot(asha, 'room-git')

// Search across files.
await view('Search')
await asha.getByLabel('Search in all files').fill('queue')
await asha.locator('.result').first().waitFor()
await shot(asha, 'room-search')

// Debugger paused at a breakpoint, seen by both people.
await view('Run and debug')
await editorFocus(19)
await asha.keyboard.press('F9')
await asha.keyboard.press('F5')
await asha.locator('.debug-state', { hasText: 'Paused at' }).waitFor({ timeout: 40000 })
await quiet()
await shot(asha, 'room-debug')
await asha.getByRole('button', { name: 'Stop', exact: true }).first().click()
await asha.locator('.debug-state', { hasText: 'Paused' }).waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
await editorFocus(19)
await asha.keyboard.press('F9') // remove the breakpoint again

// Problems from the sandbox checker.
await view('Explorer')
await asha.getByRole('button', { name: 'New file', exact: true }).click()
await asha.getByLabel('File name').fill('stats.py')
await asha.keyboard.press('Enter')
await asha.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name: 'stats.py', exact: true }).waitFor()
await asha.evaluate(text => window.__coderoom.editor.editor.getModel().setValue(text), 'def mean(values)\n    return sum(values) / len(values)\n\nprint(mean([3, 4, 5]))\n')
await asha.getByRole('tab', { name: /Problems/ }).click()
await asha.locator('.bottom-body .result').first().waitFor({ timeout: 30000 })
await shot(asha, 'room-problems')

// AI assistant (stub mode until a key is set).
await asha.getByRole('tab', { name: 'AI' }).click()
await asha.getByLabel('Ask the assistant').fill('Why does mean() not run?')
await asha.keyboard.press('Enter')
await asha.locator('.ai-log li.assistant').waitFor()
await asha.keyboard.press('Control+Alt+F')
await asha.getByRole('button', { name: 'Review and apply' }).waitFor()
await shot(asha, 'room-ai')

// Live preview of a web page.
await asha.getByRole('button', { name: 'New file', exact: true }).click()
await asha.getByLabel('File name').fill('index.html')
await asha.keyboard.press('Enter')
await asha.getByRole('navigation', { name: 'Open files' }).getByRole('button', { name: 'index.html', exact: true }).waitFor()
await asha.evaluate(text => window.__coderoom.editor.editor.getModel().setValue(text), '<!doctype html>\n<style>\n  body { font: 16px system-ui; margin: 32px; color: #15181e; }\n  li { padding: 4px 0; }\n</style>\n<h1>Road map</h1>\n<ol id="route"></ol>\n<script>\n  for (const city of [\'Pune\', \'Kolhapur\', \'Belagavi\', \'Hubballi\', \'Davangere\', \'Bengaluru\']) {\n    route.insertAdjacentHTML(\'beforeend\', `<li>${city}</li>`)\n  }\n</script>\n')
await asha.getByRole('tab', { name: 'Preview' }).click()
await asha.frameLocator('iframe[title="Live preview"]').locator('li').first().waitFor({ timeout: 15000 })
await asha.getByRole('tab', { name: 'Terminal' }).click()
await shot(asha, 'room-preview')

// Split editor with the command palette open.
await editorFocus(1)
await asha.keyboard.press('Control+\\')
await asha.locator('.group').nth(1).waitFor()
await asha.locator('.tree-item', { hasText: 'main.js' }).click()
await asha.keyboard.press('Control+Shift+P')
await asha.getByLabel('Command or file name').fill('>debug')
await shot(asha, 'room-split-palette')
await asha.keyboard.press('Escape')

await view('Extensions')
await shot(asha, 'room-extensions')
await asha.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Settings' }).click()
await shot(asha, 'room-settings')
await asha.keyboard.press('Escape')
await editorFocus(1)
await asha.keyboard.press('Control+Alt+K')
await shot(asha, 'room-shortcuts')
await asha.keyboard.press('Escape')

// Every other page, signed in and out, at both widths.
for (const [suffix, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const guest = await (await browser.newContext({ baseURL: base, viewport })).newPage()
  for (const [route, name] of [['/', 'home'], ['/signup', 'signup'], ['/login', 'login'], ['/forgot', 'forgot'], ['/reset?token=demo', 'reset'], ['/missing', 'not-found']]) {
    await guest.goto(route)
    await guest.waitForSelector('main')
    await shot(guest, `${name}-${suffix}`)
    if (name === 'home') await guest.screenshot({ path: `${out}/home-full-${suffix}.png`, fullPage: true })
  }
  const user = await person('Asha Rao', viewport)
  for (const [route, name, ready] of [['/dashboard', 'dashboard', '.rooms'], ['/settings', 'settings', '.swatches'], [`/room/${id}`, 'room', '.monaco-editor']]) {
    await user.goto(route)
    await user.waitForSelector(ready)
    if (name !== 'room' || suffix === 'mobile') await shot(user, `${name}-${suffix}`)
  }
  if (suffix === 'mobile') {
    await user.getByRole('button', { name: 'Toggle side bar' }).click()
    await shot(user, 'room-explorer-mobile')
    await user.getByRole('button', { name: 'Toggle room panel' }).click()
    await shot(user, 'room-panel-mobile')
  }
}
const fresh = await person('New Person')
await fresh.goto('/dashboard')
await fresh.waitForSelector('.dash-list .state')
await shot(fresh, 'dashboard-empty')

console.log('horizontal overflow:', overflow.length ? overflow.join(', ') : 'none')
await browser.close()
await server.close()
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
