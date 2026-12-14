import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import * as Y from 'yjs'
import { setupWSConnection, setPersistence } from '@y/websocket-server/utils'

const root = path.dirname(fileURLToPath(import.meta.url))

// Only these files are ever served, so there is no path traversal to guard against.
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/bundle.js': ['bundle.js', 'text/javascript'],
}

// The room name doubles as a file name, so it is validated before anything touches it.
const roomPath = /^\/ws\/([A-Za-z0-9_-]{1,64})(\?.*)?$/

// Rooms are saved to disk so code survives a server restart.
// shortcut: rewrites the whole room file (at most every 500 ms); use y-leveldb if rooms get large or busy.
function persistTo (dir) {
  fs.mkdirSync(dir, { recursive: true })
  const pending = new Map() // doc -> timer
  const file = name => path.join(dir, `${name}.bin`)
  const save = doc => {
    clearTimeout(pending.get(doc))
    pending.delete(doc)
    fs.writeFileSync(file(doc.name) + '.tmp', Y.encodeStateAsUpdate(doc))
    fs.renameSync(file(doc.name) + '.tmp', file(doc.name))
  }
  setPersistence({
    bindState (name, doc) {
      if (fs.existsSync(file(name))) Y.applyUpdate(doc, fs.readFileSync(file(name)))
      doc.on('update', () => {
        if (!pending.has(doc)) pending.set(doc, setTimeout(save, 500, doc))
      })
    },
    async writeState (_name, doc) { save(doc) },
  })
  return () => [...pending.keys()].forEach(save)
}

export function start (port = 3000, dataDir = path.join(root, 'data')) {
  const flush = persistTo(dataDir)

  const server = http.createServer((req, res) => {
    const entry = files[req.url.split('?')[0]]
    if (!entry) return res.writeHead(404).end('Not found')
    fs.readFile(path.join(root, 'public', entry[0]), (err, body) => {
      if (err) return res.writeHead(500).end('Missing file. Run: npm run build')
      res.writeHead(200, { 'Content-Type': entry[1] }).end(body)
    })
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
  server.on('upgrade', (req, socket, head) => {
    const match = roomPath.exec(req.url)
    if (!match) return socket.destroy()
    wss.handleUpgrade(req, socket, head, ws => {
      ws.on('error', console.error) // an oversized message must not crash the server
      setupWSConnection(ws, req, { docName: match[1] })
    })
  })

  const close = () => {
    flush()
    wss.clients.forEach(c => c.terminate())
    server.close()
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, () => resolve({ port: server.address().port, close }))
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const app = await start(Number(process.env.PORT) || 3000)
  console.log(`Collaborative editor running at http://localhost:${app.port}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { app.close(); process.exit(0) })
}
