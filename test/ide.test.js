// Git, AI and preview through the real server and room channel.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { start } from '../server.js'
import { readTree, textOf } from '../shared/tree.js'
import { api, channel, join, rmDir, signup, tempDir, until } from './helpers.js'

process.env.GIT_ALLOW_PRIVATE = '1'

// Request/reply over the room channel.
let rid = 0
const ask = async (c, msg) => {
  const id = `r${++rid}`
  c.send({ ...msg, rid: id })
  await until(() => c.got.some(m => m.t === 'reply' && m.rid === id), `reply to ${msg.t} ${msg.op ?? msg.mode ?? ''}`, 30000)
  const reply = c.got.find(m => m.t === 'reply' && m.rid === id)
  if (reply.error) throw new Error(reply.error)
  return reply.data
}

// A real Git server: git http-backend behind a tiny CGI bridge.
function gitServer (root) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const cgi = spawn('git', ['http-backend'], {
      env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] ?? '', REMOTE_ADDR: '127.0.0.1' },
    })
    req.pipe(cgi.stdin)
    let head = Buffer.alloc(0)
    let sent = false
    cgi.stdout.on('data', chunk => {
      if (sent) return res.write(chunk)
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      const headers = {}
      let status = 200
      for (const line of head.subarray(0, end).toString().split('\r\n')) {
        const [k, ...v] = line.split(': ')
        if (k.toLowerCase() === 'status') status = parseInt(v.join(': '))
        else headers[k] = v.join(': ')
      }
      res.writeHead(status, headers)
      res.write(head.subarray(end + 4))
      sent = true
    })
    cgi.on('close', () => res.end())
  })
  return new Promise(resolve => server.listen(0, () => resolve(server)))
}

test('git: init, stage, commit, branch, checkout, diff, history, discard and clone', { timeout: 120000 }, async () => {
  const dir = tempDir()
  const server = await start(0, dir)
  const alice = await signup(server.port, 'Alice')
  const bob = await signup(server.port, 'Bob')
  const { data: { id: room } } = await api(server.port, 'POST', 'rooms', { cookie: alice.cookie, body: { name: 'git' } })
  const { data: invite } = await api(server.port, 'POST', `rooms/${room}/invite`, { cookie: alice.cookie, body: { role: 'viewer' } })
  await api(server.port, 'POST', 'join', { cookie: bob.cookie, body: { code: invite.code } })
  const a = channel(server.port, room, alice)
  const b = channel(server.port, room, bob)
  await Promise.all([a.ready(), b.ready()])
  const doc = join(server.port, room, alice)
  await until(() => doc.provider.synced && [...readTree(doc.doc).values()].length, 'doc')
  const main = [...readTree(doc.doc).values()].find(n => n.name === 'main.js')

  assert.equal((await ask(a, { t: 'git', op: 'status' })).ready, false)
  await assert.rejects(ask(b, { t: 'git', op: 'init' }), /Viewers/)
  await ask(a, { t: 'git', op: 'init' })
  await until(() => b.last('git')?.op === 'init', 'others told')
  let s = await ask(a, { t: 'git', op: 'status' })
  assert.deepEqual(s.changes.map(c => [c.path, c.staged, c.unstaged]), [['main.js', null, 'U']])
  await assert.rejects(ask(a, { t: 'git', op: 'commit', message: 'x' }), /Stage/)
  s = await ask(a, { t: 'git', op: 'stage', paths: ['main.js'] })
  assert.equal(s.changes[0].staged, 'A')
  s = await ask(a, { t: 'git', op: 'commit', message: 'First commit' })
  assert.deepEqual(s.changes, [])
  assert.equal(s.branch, 'main')

  textOf(doc.doc, main.id).insert(0, '// changed\n')
  await until(async () => true, 'x')
  await new Promise(r => setTimeout(r, 300))
  s = await ask(a, { t: 'git', op: 'status' })
  assert.deepEqual(s.changes.map(c => [c.path, c.staged, c.unstaged]), [['main.js', null, 'M']])
  const diff = await ask(b, { t: 'git', op: 'diff', path: 'main.js' })
  assert.ok(diff.after.startsWith('// changed') && !diff.before.startsWith('// changed'))
  await assert.rejects(ask(a, { t: 'git', op: 'checkout', name: 'main' }), /Commit or discard/)
  await ask(a, { t: 'git', op: 'discard', paths: ['main.js'] })
  await until(() => !textOf(doc.doc, main.id).toString().startsWith('// changed'), 'discard reaches the doc')

  // A branch with a new file; switching back removes it from the project.
  await ask(a, { t: 'git', op: 'branch', name: 'feature/x' })
  doc.doc.transact(() => {})
  const { addNode } = await import('../shared/tree.js')
  addNode(doc.doc, { name: 'extra.js', content: 'extra\n' })
  await new Promise(r => setTimeout(r, 300))
  await ask(a, { t: 'git', op: 'stage', paths: ['extra.js'] })
  await ask(a, { t: 'git', op: 'commit', message: 'Add extra' })
  s = await ask(a, { t: 'git', op: 'checkout', name: 'main' })
  assert.deepEqual(s.branches.sort(), ['feature/x', 'main'])
  await until(() => ![...readTree(doc.doc).values()].some(n => n.name === 'extra.js'), 'checkout main removes extra.js')
  await ask(a, { t: 'git', op: 'checkout', name: 'feature/x' })
  await until(() => [...readTree(doc.doc).values()].some(n => n.name === 'extra.js'), 'checkout feature brings it back')
  const log = await ask(b, { t: 'git', op: 'log' })
  assert.deepEqual(log.map(c => c.message), ['Add extra', 'First commit'])
  const shown = await ask(b, { t: 'git', op: 'show', oid: log[0].oid })
  assert.deepEqual(shown.files.map(f => [f.path, f.after]), [['extra.js', 'extra\n']])
  await assert.rejects(ask(a, { t: 'git', op: 'branch', name: '../bad' }), /branch names/)

  // Clone from a real git server into a second room.
  const remote = path.join(dir, 'remote')
  fs.mkdirSync(remote)
  execFileSync('git', ['init', '-q', '-b', 'main', path.join(remote, 'demo')])
  fs.mkdirSync(path.join(remote, 'demo', 'src'))
  fs.writeFileSync(path.join(remote, 'demo', 'src', 'app.py'), 'print("cloned")\n')
  fs.writeFileSync(path.join(remote, 'demo', 'logo.bin'), Buffer.from([0, 1, 2]))
  execFileSync('git', ['-C', path.join(remote, 'demo'), 'add', '.'])
  execFileSync('git', ['-C', path.join(remote, 'demo'), '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'Remote commit'])
  const gs = await gitServer(remote)
  const { data: { id: room2 } } = await api(server.port, 'POST', 'rooms', { cookie: alice.cookie, body: { name: 'clone' } })
  const c2 = channel(server.port, room2, alice)
  await c2.ready()
  await assert.rejects(ask(c2, { t: 'git', op: 'clone', url: 'file:///etc' }), /http/)
  const cloned = await ask(c2, { t: 'git', op: 'clone', url: `http://localhost:${gs.address().port}/demo` })
  assert.equal(cloned.skipped, 1, 'binary file skipped')
  const d2 = join(server.port, room2, alice)
  await until(() => d2.provider.synced && [...readTree(d2.doc).values()].some(n => n.path === 'src/app.py'), 'cloned files in project')
  assert.ok(![...readTree(d2.doc).values()].some(n => n.name === 'main.js'), 'clone replaced the starter file')
  assert.deepEqual((await ask(c2, { t: 'git', op: 'log' })).map(c => c.message), ['Remote commit'])
  assert.deepEqual((await ask(c2, { t: 'git', op: 'status' })).changes, [])

  gs.close()
  for (const x of [doc, d2]) x.leave()
  for (const x of [a, b, c2]) x.ws.close()
  await server.close()
  rmDir(dir)
})

test('AI: stub mode without a key, Claude with one, key never returned', { timeout: 60000 }, async () => {
  // A stand-in for the Claude API that records what it was sent.
  const seen = []
  const fake = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      seen.push({ url: req.url, key: req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, ''), beta: req.headers['anthropic-beta'], body: JSON.parse(body) })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: 'Real answer from the model.' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }))
    })
  })
  await new Promise(r => fake.listen(0, r))
  process.env.ANTHROPIC_BASE_URL = `http://localhost:${fake.address().port}`
  const dir = tempDir()
  const server = await start(0, dir)
  const carol = await signup(server.port, 'Carol')
  const { data: { id: room } } = await api(server.port, 'POST', 'rooms', { cookie: carol.cookie, body: { name: 'ai' } })
  const c = channel(server.port, room, carol)
  await c.ready()

  const stub = await ask(c, { t: 'ai', mode: 'explain', file: 'main.js', language: 'javascript', code: 'function greet () {}\n' })
  assert.ok(stub.stub)
  assert.match(stub.text, /greet/)
  const fix = await ask(c, { t: 'ai', mode: 'fix', file: 'a.c', language: 'cpp', code: 'int main(){\nreturn 0;   \n}' })
  assert.match(fix.text, /```cpp\nint main\(\)\{\n  return 0;\n\}\n```/)
  assert.equal((await ask(c, { t: 'ai', mode: 'complete', file: 'a.js', prefix: 'for (', suffix: ')' })).text, 'let i = 0; i < 10; i++')
  assert.equal(seen.length, 0)

  assert.equal((await api(server.port, 'PATCH', 'me', { cookie: carol.cookie, body: { settings: { ai: { provider: 'anthropic', key: 'short' } } } })).status, 400)
  const saved = await api(server.port, 'PATCH', 'me', { cookie: carol.cookie, body: { settings: { ai: { provider: 'anthropic', model: 'claude-sonnet-5-5', key: 'sk-ant-test-0123456789abcdef' } } } })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.user.settings.ai.hasKey, true)
  assert.ok(!JSON.stringify(saved.data).includes('sk-ant-test'), 'key not echoed')
  assert.ok(!JSON.stringify((await api(server.port, 'GET', 'me', { cookie: carol.cookie })).data).includes('sk-ant-test'))

  const real = await ask(c, { t: 'ai', mode: 'chat', file: 'main.js', language: 'javascript', code: 'let x = 1', messages: [{ role: 'user', text: 'What is x?' }] })
  assert.equal(real.text, 'Real answer from the model.')
  assert.equal(seen[0].key, 'sk-ant-test-0123456789abcdef')
  assert.equal(seen[0].body.model, 'claude-sonnet-5-5')
  assert.equal(seen[0].body.fallbacks, 'default')
  assert.match(seen[0].beta, /server-side-fallback-2026-07-01/)
  assert.match(seen[0].body.messages.at(-1).content, /let x = 1[\s\S]*What is x\?/)
  await ask(c, { t: 'ai', mode: 'complete', file: 'a.js', prefix: 'const a = ', suffix: '' })
  assert.equal(seen[1].body.output_config.effort, 'low')

  // Removing the key returns to stub mode.
  await api(server.port, 'PATCH', 'me', { cookie: carol.cookie, body: { settings: { ai: { key: null } } } })
  assert.ok((await ask(c, { t: 'ai', mode: 'chat', messages: [{ role: 'user', text: 'hi' }] })).stub)
  delete process.env.ANTHROPIC_BASE_URL
  c.ws.close()
  fake.close()
  await server.close()
  rmDir(dir)
})

test('preview links are signed, per room, and sandboxed', async () => {
  const dir = tempDir()
  const server = await start(0, dir)
  const dan = await signup(server.port, 'Dan')
  const eve = await signup(server.port, 'Eve')
  const { data: { id: room } } = await api(server.port, 'POST', 'rooms', { cookie: dan.cookie, body: { name: 'web' } })
  const doc = join(server.port, room, dan)
  await until(() => doc.provider.synced && readTree(doc.doc).size, 'doc')
  const { addNode } = await import('../shared/tree.js')
  addNode(doc.doc, { name: 'index.html', content: '<h1>Hello preview</h1>' })
  await new Promise(r => setTimeout(r, 700))
  assert.equal((await api(server.port, 'POST', `rooms/${room}/preview`, { cookie: eve.cookie, body: {} })).status, 404)
  assert.equal((await api(server.port, 'POST', 'rooms', { cookie: dan.cookie, body: { name: 'x', template: 'constructor' } })).status, 400, 'unknown template')
  const py = await api(server.port, 'POST', 'rooms', { cookie: dan.cookie, body: { name: 'py', template: 'python' } })
  const pyDoc = join(server.port, py.data.id, dan)
  await until(() => pyDoc.provider.synced && [...readTree(pyDoc.doc).values()].map(n => n.path).sort().join() === 'helpers.py,main.py', 'python template files')
  pyDoc.leave()
  const { data } = await api(server.port, 'POST', `rooms/${room}/preview`, { cookie: dan.cookie, body: {} })
  const res = await fetch(`http://localhost:${server.port}/preview/${data.token}/`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-security-policy'), /^sandbox allow-scripts/)
  assert.match(await res.text(), /Hello preview/)
  assert.equal((await fetch(`http://localhost:${server.port}/preview/${data.token}x/`)).status, 403)
  assert.equal((await fetch(`http://localhost:${server.port}/preview/${data.token}/missing.css`)).status, 404)
  doc.leave()
  await server.close()
  rmDir(dir)
})
