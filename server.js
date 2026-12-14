import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
import { WebSocketServer } from 'ws'
import { createApi } from './lib/api.js'
import { loadSecret, verify } from './lib/auth.js'
import { openDb } from './lib/db.js'
import { createGit } from './lib/git.js'
import { createHub } from './lib/hub.js'
import { runnerStatus } from './lib/runner.js'
import { createSync } from './lib/sync.js'
import { exportProject } from './shared/tree.js'

const root = path.dirname(fileURLToPath(import.meta.url))
const publicDir = path.join(root, 'public')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }
const pages = /^\/(|signup|login|forgot|reset|dashboard|settings|room\/[a-f0-9]{16}|invite\/[A-Za-z0-9_-]{8,32})$/
const channel = /^\/(sync|room)\/([a-f0-9]{16})(\?.*)?$/

// Browsers attach cookies to cross-site requests and sockets, so the Origin must match.
const sameOrigin = req => {
  if (!req.headers.origin) return true
  try { return new URL(req.headers.origin).host === req.headers.host } catch { return false }
}

export function start (port = 3000, dataDir = process.env.DATA_DIR || path.join(root, 'data'), tls) {
  const db = openDb(dataDir)
  const sync = createSync(db)
  const git = createGit(path.join(dataDir, 'git'), sync)
  const hub = createHub(db, sync, git)
  const secret = loadSecret(dataDir)
  const api = createApi({ db, secret, hub, sync, git, secure: !!tls })
  const zipped = new Map() // file -> gzipped body

  function serveFile (req, res, pathname) {
    let file = path.join(publicDir, pathname)
    let status = 200
    const isAsset = file.startsWith(publicDir + path.sep) && types[path.extname(file)] && !file.endsWith('.html') && fs.existsSync(file)
    if (!isAsset) {
      status = pages.test(pathname) ? 200 : 404
      file = path.join(publicDir, 'index.html')
    }
    const type = types[path.extname(file)]
    const gzip = /text|javascript/.test(type) && String(req.headers['accept-encoding']).includes('gzip')
    fs.stat(file, (error, stat) => {
      if (error) return res.writeHead(500).end('Missing file. Run: npm run build')
      const key = `${file}:${stat.mtimeMs}`
      let body = gzip ? zipped.get(key) : null
      if (!body) {
        body = fs.readFileSync(file)
        if (gzip) zipped.set(key, body = zlib.gzipSync(body))
      }
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': isAsset ? 'public, max-age=3600' : 'no-cache',
        ...(gzip && { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }),
      }).end(req.method === 'HEAD' ? undefined : body)
    })
  }

  // Live preview of a room's web files. The page runs in a sandbox with its own opaque origin, so its scripts
  // cannot read CodeRoom's cookies or call its API; the signed token in the path is what grants access.
  function preview (req, res, pathname) {
    const [, , token, ...rest] = pathname.split('/')
    const claim = verify(token, secret)
    if (!claim || claim.kind !== 'preview' || !hub.roleOf(claim.room, claim.sub)) return res.writeHead(403).end('This preview link has expired. Reopen the preview.')
    const want = rest.join('/') || 'index.html'
    const file = sync.withDoc(claim.room, exportProject).find(f => f.type === 'file' && f.path === want)
    if (!file) return res.writeHead(404, { 'Content-Type': 'text/plain' }).end(`${want} is not in this project.`)
    const ext = path.extname(want).toLowerCase()
    res.writeHead(200, {
      'Content-Type': { '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' }[ext] ?? 'text/plain',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-modals; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'none'; frame-ancestors 'self'",
    }).end(file.content)
  }

  const handler = (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    let pathname
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname) } catch { return res.writeHead(400).end('Bad request') }
    if (pathname.includes('\0')) return res.writeHead(400).end('Bad request')
    if (pathname.startsWith('/preview/') && req.method === 'GET') return preview(req, res, pathname)
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; worker-src 'self' blob:; media-src 'self' blob:; frame-src 'self'")
    if (pathname.startsWith('/api/')) return api.handle(req, res, pathname, sameOrigin)
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    serveFile(req, res, pathname)
  }
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler)

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
  server.on('upgrade', (req, socket, head) => {
    const reject = status => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
    socket.on('error', () => {})
    const match = channel.exec(req.url)
    if (!match || !sameOrigin(req)) return reject('403 Forbidden')
    const user = api.userOf(req)
    if (!user) return reject('401 Unauthorized')
    const [, kind, roomId] = match
    if (!hub.roleOf(roomId, user.id)) return reject('403 Forbidden')
    wss.handleUpgrade(req, socket, head, ws => {
      ws.on('error', error => console.error(error.message)) // an oversized message must not crash the server
      if (kind === 'sync') sync.connect(ws, roomId, user, () => hub.canEdit(hub.roleOf(roomId, user.id)))
      else hub.connect(ws, roomId, user)
    })
  })

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    hub.close()
    sync.flush()
    wss.clients.forEach(c => c.terminate())
    server.closeAllConnections()
    server.close()
    // Socket close handlers still write to the database, so close it after they have run.
    return new Promise(resolve => setTimeout(() => { sync.flush(); db.close(); resolve() }, 100))
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, () => resolve({ port: server.address().port, close, db }))
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { HTTPS_CERT, HTTPS_KEY } = process.env
  const tls = HTTPS_CERT && HTTPS_KEY ? { cert: fs.readFileSync(HTTPS_CERT), key: fs.readFileSync(HTTPS_KEY) } : undefined
  const port = Number(process.env.PORT) || 3000
  const app = await start(port, undefined, tls)
  const scheme = tls ? 'https' : 'http'
  console.log(`CodeRoom is running at ${scheme}://localhost:${app.port}`)
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list) if (net.family === 'IPv4' && !net.internal) console.log(`  on your network: ${scheme}://${net.address}:${app.port}`)
  }
  runnerStatus().then(s => console.log(s.mode === 'docker'
    ? `Code runner: Docker (images ready: ${s.ready.join(', ') || 'none yet, downloading'})`
    : s.mode === 'local' ? 'Code runner: LOCAL, NOT SANDBOXED (UNSAFE_LOCAL_RUNNER=1)' : 'Code runner: off. Start Docker to run code.'))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0) })
}
