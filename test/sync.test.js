// Two real clients against the real server: convergence, presence, late join, restart.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { start } from '../server.js'

const until = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const join = (port, room) => {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(`ws://localhost:${port}/ws`, room, doc, { WebSocketPolyfill: WebSocket, disableBc: true })
  return { doc, provider, text: doc.getText('code'), leave: () => { provider.destroy(); doc.destroy() } }
}

test('two users stay in sync, and the room survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-'))
  let server = await start(0, dir)
  const alice = join(server.port, 'demo')
  const bob = join(server.port, 'demo')
  await until(() => alice.provider.synced && bob.provider.synced, 'first sync')

  alice.text.insert(0, 'hello world')
  await until(() => bob.text.toString() === 'hello world', 'bob to receive text')

  // Concurrent edits: both are applied locally before either has seen the other's.
  alice.text.insert(0, 'A:')
  bob.text.insert(0, 'B:')
  alice.text.delete(4, 5)
  bob.text.insert(bob.text.length, '!')
  const expected = () => {
    const s = alice.text.toString()
    return s === bob.text.toString() && s.includes('A:') && s.includes('B:') && s.endsWith('!')
  }
  await until(expected, 'concurrent edits to converge')

  // Offline edits merge on reconnect.
  bob.provider.disconnect()
  alice.text.insert(0, 'online|')
  bob.text.insert(bob.text.length, '|offline')
  bob.provider.connect()
  await until(() => alice.text.toString() === bob.text.toString() &&
    alice.text.toString().startsWith('online|') && alice.text.toString().endsWith('|offline'), 'offline merge')

  // Presence
  alice.provider.awareness.setLocalStateField('user', { name: 'Alice' })
  await until(() => bob.provider.awareness.getStates().get(alice.doc.clientID)?.user.name === 'Alice', 'presence')

  // Rooms are isolated
  const stranger = join(server.port, 'other')
  await until(() => stranger.provider.synced, 'other room sync')
  assert.equal(stranger.text.toString(), '')

  const final = alice.text.toString()
  alice.leave()
  await until(() => !bob.provider.awareness.getStates().has(alice.doc.clientID), 'presence removed')
  bob.leave()
  stranger.leave()
  server.close()

  // Restart: a late joiner gets everything back from disk.
  server = await start(0, dir)
  const carol = join(server.port, 'demo')
  await until(() => carol.text.toString() === final, 'state restored')
  carol.leave()
  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('invalid room names are rejected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-'))
  const server = await start(0, dir)
  const ws = new WebSocket(`ws://localhost:${server.port}/ws/..%2F..%2Fetc`)
  await new Promise((resolve, reject) => {
    ws.on('error', resolve)
    ws.on('open', () => reject(new Error('should not connect')))
  })
  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
