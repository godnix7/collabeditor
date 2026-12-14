import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

process.env.AUTH_BURST = '1000'

export const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-'))
export const rmDir = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })

export const until = async (check, what, ms = 5000) => {
  for (let i = 0; i < ms / 25; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail(`timed out waiting for ${what}`)
}

export async function api (port, method, route, { cookie, body, origin } = {}) {
  const res = await fetch(`http://localhost:${port}/api/${route}`, {
    method,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin }) },
    body: body && JSON.stringify(body),
  })
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] }
}

export async function signup (port, name) {
  const res = await api(port, 'POST', 'signup', { body: { name, email: `${name.toLowerCase()}@example.test`, password: 'test-password-1' } })
  assert.equal(res.status, 200, JSON.stringify(res.data))
  return { ...res.data.user, cookie: res.cookie }
}

// y-websocket cannot set headers, so tests add the session cookie to the socket themselves.
const socketAs = (cookie, headers = {}) => class extends WebSocket {
  constructor (url, protocols) { super(url, protocols, { headers: { Cookie: cookie, ...headers } }) }
}

export const join = (port, room, user) => {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(`ws://localhost:${port}/sync`, room, doc, { WebSocketPolyfill: socketAs(user.cookie), disableBc: true })
  return { doc, provider, leave: () => { provider.destroy(); doc.destroy() } }
}

export function channel (port, room, user) {
  const ws = new (socketAs(user.cookie))(`ws://localhost:${port}/room/${room}`)
  const got = []
  ws.on('message', data => got.push(JSON.parse(data)))
  ws.on('error', () => {})
  return {
    ws, got,
    send: msg => ws.send(JSON.stringify(msg)),
    last: t => got.findLast(m => m.t === t),
    output: () => got.filter(m => m.t === 'output').map(m => m.data).join(''),
    ready: () => until(() => got.some(m => m.t === 'hello'), 'hello', 15000),
  }
}

// Resolves with the HTTP status that refused the socket, or 'open'.
export const tryConnect = (url, headers) => new Promise(resolve => {
  const ws = new WebSocket(url, { headers })
  ws.on('unexpected-response', (_req, res) => resolve(res.statusCode))
  ws.on('open', () => { ws.close(); resolve('open') })
  ws.on('error', () => resolve('error'))
})
