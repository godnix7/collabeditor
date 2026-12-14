// Real clients against the real server: convergence, presence, roles, restart.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { start } from '../server.js'
import { addNode, filesMap, readTree, removeNode, textOf } from '../shared/tree.js'
import { api, channel, join, rmDir, signup, tempDir, tryConnect, until } from './helpers.js'

const mainText = client => {
  const main = [...readTree(client.doc).values()].find(n => n.name === 'main.js')
  return main && textOf(client.doc, main.id)
}

test('two users stay in sync, roles are enforced, and the room survives a restart', async () => {
  const dir = tempDir()
  let server = await start(0, dir)
  const alice = await signup(server.port, 'Alice')
  const bob = await signup(server.port, 'Bob')
  const { data: { id: room } } = await api(server.port, 'POST', 'rooms', { cookie: alice.cookie, body: { name: 'demo' } })
  const invite = await api(server.port, 'POST', `rooms/${room}/invite`, { cookie: alice.cookie, body: { role: 'editor' } })

  assert.equal(await tryConnect(`ws://localhost:${server.port}/sync/${room}`, { Cookie: bob.cookie }), 403, 'non-member refused')
  assert.equal((await api(server.port, 'POST', 'join', { cookie: bob.cookie, body: { code: invite.data.code } })).status, 200)

  const a = join(server.port, room, alice)
  let b = join(server.port, room, bob)
  await until(() => a.provider.synced && b.provider.synced && mainText(a) && mainText(b), 'first sync')
  assert.equal([...filesMap(a.doc)].length, 1, 'exactly one default file')

  const at = mainText(a)
  let bt = mainText(b)
  at.delete(0, at.length)
  at.insert(0, 'hello world')
  await until(() => bt.toString() === 'hello world', 'bob to receive text')

  // Concurrent edits: both are applied locally before either has seen the other's.
  at.insert(0, 'A:')
  bt.insert(0, 'B:')
  at.delete(4, 5)
  bt.insert(bt.length, '!')
  await until(() => {
    const s = at.toString()
    return s === bt.toString() && s.includes('A:') && s.includes('B:') && s.endsWith('!')
  }, 'concurrent edits to converge')

  // Offline edits merge on reconnect.
  b.provider.disconnect()
  at.insert(0, 'online|')
  bt.insert(bt.length, '|offline')
  b.provider.connect()
  await until(() => at.toString() === bt.toString() && at.toString().startsWith('online|') && at.toString().endsWith('|offline'), 'offline merge')

  // Files and folders sync, and a concurrent delete wins over an edit inside it.
  const folder = addNode(a.doc, { name: 'src', type: 'folder' })
  const util = addNode(a.doc, { name: 'util.js', parent: folder })
  await until(() => textOf(b.doc, util), 'new file')
  assert.equal(readTree(b.doc).get(util).path, 'src/util.js')
  removeNode(b.doc, folder)
  await until(() => !filesMap(a.doc).has(util) && !filesMap(a.doc).has(folder), 'delete folder')

  // Presence carries the signed-in identity, whatever the client claims.
  a.provider.awareness.setLocalStateField('user', { name: 'Mallory' })
  await until(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user.name === 'Alice', 'presence')

  // Bob cannot remove or overwrite Alice's cursor.
  b.provider.awareness.states.delete(a.doc.clientID)
  b.provider.awareness.meta.set(a.doc.clientID, { clock: 1000, lastUpdated: Date.now() })
  b.provider.awareness.emit('update', [{ added: [], updated: [], removed: [a.doc.clientID] }, 'local'])
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.ok(a.provider.awareness.getStates().get(a.doc.clientID), 'still there for Alice')
  const late = join(server.port, room, alice)
  await until(() => late.provider.awareness.getStates().get(a.doc.clientID)?.user.name === 'Alice', 'still there on the server')
  late.leave()

  // A viewer receives edits but cannot make them.
  const owner = channel(server.port, room, alice)
  const other = channel(server.port, room, bob)
  await Promise.all([owner.ready(), other.ready()])
  owner.send({ t: 'role', userId: bob.id, role: 'viewer' })
  await until(() => other.last('role')?.role === 'viewer', 'role change')
  bt.insert(0, 'VIEWER|')
  other.send({ t: 'lock', locked: true })
  await until(() => other.last('error'), 'viewer refused')
  at.insert(0, 'after|')
  await until(() => bt.toString().includes('after|'), 'viewer still receives')
  assert.ok(!at.toString().includes('VIEWER|'), 'viewer edit was dropped')
  // Start Bob again so the refused local edit is gone from that copy.
  b.leave()
  b = join(server.port, room, bob)
  await until(() => b.provider.synced && mainText(b), 'bob rejoin')
  bt = mainText(b)

  // Chat and comments
  other.send({ t: 'chat', text: 'hi from bob' })
  await until(() => owner.last('chat')?.message.text === 'hi from bob', 'chat')
  owner.send({ t: 'comment', fileId: 'x', anchor: '{}', line: 1, text: 'check this' })
  await until(() => other.last('comments')?.comments.length === 1, 'comment')

  // Version history: restore is a forward edit that reaches every client.
  const saved = at.toString()
  owner.send({ t: 'save', label: 'v1' })
  await until(() => owner.last('snapshots')?.snapshots[0].label === 'v1', 'snapshot')
  const v1 = owner.last('snapshots').snapshots[0].id
  at.insert(0, 'later change|')
  await until(() => bt.toString().startsWith('later change|'), 'later change')
  owner.send({ t: 'restore', id: v1 })
  await until(() => at.toString() === saved && bt.toString() === saved, 'restore')

  // Locked rooms refuse new people; kicked people stay out.
  const carol = await signup(server.port, 'Carol')
  owner.send({ t: 'lock', locked: true })
  await until(() => owner.last('lock')?.locked, 'lock')
  assert.equal((await api(server.port, 'POST', 'join', { cookie: carol.cookie, body: { code: invite.data.code } })).status, 403)
  owner.send({ t: 'kick', userId: bob.id })
  await until(() => other.last('kicked'), 'kick')
  assert.equal(await tryConnect(`ws://localhost:${server.port}/sync/${room}`, { Cookie: bob.cookie }), 403)
  assert.equal((await api(server.port, 'POST', 'join', { cookie: bob.cookie, body: { code: invite.data.code } })).status, 403)

  const final = at.toString()
  b.leave()
  a.leave()
  owner.ws.close()
  await server.close()

  // Restart: a late joiner gets everything back from the database.
  server = await start(0, dir)
  const again = join(server.port, room, alice)
  await until(() => mainText(again)?.toString() === final, 'state restored')
  again.leave()
  await server.close()
  rmDir(dir)
})

test('accounts, sessions and input checks', async () => {
  const dir = tempDir()
  const server = await start(0, dir)
  const call = (method, route, opts) => api(server.port, method, route, opts)
  const dana = await signup(server.port, 'Dana')
  assert.equal(server.db.get('SELECT pass FROM users').pass.includes('test-password-1'), false, 'password is hashed')
  assert.equal((await call('POST', 'signup', { body: { name: 'D', email: 'dana@example.test', password: 'test-password-1' } })).status, 409)
  assert.equal((await call('POST', 'signup', { body: { name: 'E', email: 'e@example.test', password: 'short' } })).status, 400)
  assert.equal((await call('POST', 'login', { body: { email: 'dana@example.test', password: 'wrong-password' } })).status, 401)
  assert.equal((await call('GET', 'rooms')).status, 401)
  assert.equal((await call('GET', 'rooms', { cookie: dana.cookie + 'x' })).status, 401, 'tampered token')
  assert.equal((await call('POST', 'rooms', { cookie: dana.cookie, body: { name: 'x' }, origin: 'http://evil.example' })).status, 403)
  assert.equal((await call('POST', 'rooms', { cookie: dana.cookie, body: { name: '' } })).status, 400)
  assert.equal((await call('GET', 'constructor', { cookie: dana.cookie })).status, 404)
  assert.equal(await tryConnect(`ws://localhost:${server.port}/sync/0000000000000000`), 401)
  assert.equal(await tryConnect(`ws://localhost:${server.port}/sync/0000000000000000`, { Cookie: dana.cookie, Origin: 'http://evil.example' }), 403)
  assert.equal(await tryConnect(`ws://localhost:${server.port}/sync/..%2F..%2Fetc`, { Cookie: dana.cookie }), 403)
  for (const path of ['/..%2Fserver.js', '/%2e%2e/server.js', '/assets/..%2F..%2Fpackage.json', '/nope']) {
    const res = await fetch(`http://localhost:${server.port}${path}`)
    assert.equal(res.status, 404, path)
    assert.ok(!(await res.text()).includes('"dependencies"'), path)
  }

  // Forgot password: the link is printed to the console; it works once.
  const lines = []
  const log = console.log
  console.log = line => lines.push(line)
  assert.equal((await call('POST', 'forgot', { body: { email: 'dana@example.test' } })).status, 200)
  await until(() => lines.length, 'reset link')
  console.log = log
  const code = /token=([\w-]+)/.exec(lines[0])[1]
  assert.equal((await call('POST', 'reset', { body: { token: code, password: 'new-password-2' } })).status, 200)
  assert.equal((await call('POST', 'reset', { body: { token: code, password: 'new-password-3' } })).status, 400)
  assert.equal((await call('GET', 'rooms', { cookie: dana.cookie })).status, 401, 'old sessions end')
  assert.equal((await call('POST', 'login', { body: { email: 'dana@example.test', password: 'new-password-2' } })).status, 200)
  await server.close()
  rmDir(dir)
})
