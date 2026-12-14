// The room channel: everything live that does not belong in the shared document.
// Chat, comments, run output, mouse pointers, roles, kick/lock, history and voice signalling.
import { exportProject, newId, restoreProject } from '../shared/tree.js'
import { limiter } from './auth.js'
import { runnerStatus, startRun } from './runner.js'

const BACKLOG = 64 * 1024
const KEEP_SNAPSHOTS = 60
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const num = value => (Number.isFinite(value) ? value : 0)

export function createHub (db, sync) {
  const rooms = new Map() // id -> {peers: Map<ws, peer>, run, backlog}
  const runLimit = limiter(10, 20)
  const talkLimit = limiter(10, 60)

  const roleOf = (roomId, userId) => db.get('SELECT role FROM members WHERE room_id = ? AND user_id = ? AND banned = 0', roomId, userId)?.role
  const canEdit = role => role === 'owner' || role === 'editor'
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)) }
  const broadcast = (id, msg, except) => { for (const ws of rooms.get(id)?.peers.keys() ?? []) if (ws !== except) send(ws, msg) }

  const members = id => db.all(`SELECT u.id, u.name, u.color, m.role, m.banned FROM members m JOIN users u ON u.id = m.user_id
    WHERE m.room_id = ? ORDER BY m.role = 'owner' DESC, u.name`, id)
  const chat = id => db.all('SELECT id, user_id AS userId, name, color, text, created FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 200', id).reverse()
  const comments = id => db.all('SELECT id, file_id AS fileId, anchor, line, parent, user_id AS userId, name, color, text, resolved, created FROM comments WHERE room_id = ? ORDER BY id', id)
  const snapshots = id => db.all('SELECT id, label, author, created FROM snapshots WHERE room_id = ? ORDER BY id DESC', id)
  const peersOf = id => [...rooms.get(id)?.peers.values() ?? []].map(p => ({ cid: p.cid, userId: p.user.id, name: p.user.name, color: p.user.color, voice: p.voice }))

  function snapshot (roomId, label, author) {
    const files = JSON.stringify(sync.withDoc(roomId, (doc, room) => { room.dirty = false; return exportProject(doc) }))
    const last = db.get('SELECT files FROM snapshots WHERE room_id = ? ORDER BY id DESC LIMIT 1', roomId)
    if (last?.files === files && label === 'Auto save') return
    db.run('INSERT INTO snapshots (room_id, label, author, files, created) VALUES (?, ?, ?, ?, ?)', roomId, label, author, files, Date.now())
    db.run('DELETE FROM snapshots WHERE room_id = ? AND id NOT IN (SELECT id FROM snapshots WHERE room_id = ? ORDER BY id DESC LIMIT ?)', roomId, roomId, KEEP_SNAPSHOTS)
    broadcast(roomId, { t: 'snapshots', snapshots: snapshots(roomId) })
  }
  const autoSave = () => { for (const [id, room] of sync.openRooms()) if (room.dirty) snapshot(id, 'Auto save', 'CodeRoom') }
  const timer = setInterval(autoSave, (Number(process.env.SNAPSHOT_S) || 120) * 1000)
  timer.unref()

  const output = (id, stream, data) => {
    const room = rooms.get(id)
    if (!room) return
    room.backlog.push({ stream, data })
    let size = room.backlog.reduce((n, c) => n + c.data.length, 0)
    while (size > BACKLOG && room.backlog.length > 1) size -= room.backlog.shift().data.length
    broadcast(id, { t: 'output', stream, data })
  }

  async function run (roomId, room, peer, msg) {
    if (room.run) return send(peer.ws, { t: 'error', text: 'A program is already running in this room.' })
    if (!runLimit(peer.user.id)) return send(peer.ws, { t: 'error', text: 'Too many runs. Wait a moment.' })
    const files = sync.withDoc(roomId, doc => exportProject(doc))
    const file = files.find(f => f.id === msg.fileId && f.type === 'file')
    if (!file) return send(peer.ws, { t: 'error', text: 'File not found.' })
    const current = room.run = { file: file.path, by: peer.user.name }
    const stdin = typeof msg.stdin === 'string' ? msg.stdin.slice(0, 16000) : ''
    room.backlog = []
    broadcast(roomId, { t: 'run', running: current })
    output(roomId, 'info', `${peer.user.name} ran ${file.path}\n`)
    if (stdin) output(roomId, 'in', stdin.endsWith('\n') ? stdin : stdin + '\n')
    const done = summary => {
      output(roomId, 'info', `${summary}\n`)
      room.run = null
      broadcast(roomId, { t: 'run', running: null })
    }
    try {
      current.process = await startRun({
        files, entry: file.path, stdin,
        onData: (stream, data) => output(roomId, stream, data),
        onExit: result => done(`${result.summary} (${result.seconds.toFixed(1)}s)`),
      })
      if (current.stopped) current.process.stop()
    } catch (error) {
      done(error.message)
    }
  }

  const handlers = {
    ptr (ctx, m) {
      broadcast(ctx.roomId, { t: 'ptr', from: ctx.peer.cid, area: text(m.area, 12), fx: num(m.fx), fy: num(m.fy), file: text(m.file, 32), line: num(m.line), col: num(m.col), gone: !!m.gone }, ctx.peer.ws)
    },
    chat ({ roomId, peer }, m) {
      const body = text(m.text, 1000)
      if (!body || !talkLimit(peer.user.id)) return
      db.run('INSERT INTO messages (room_id, user_id, name, color, text, created) VALUES (?, ?, ?, ?, ?, ?)', roomId, peer.user.id, peer.user.name, peer.user.color, body, Date.now())
      db.run('DELETE FROM messages WHERE room_id = ? AND id NOT IN (SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 500)', roomId, roomId)
      broadcast(roomId, { t: 'chat', message: chat(roomId).at(-1) })
    },
    typing ({ roomId, peer }) { broadcast(roomId, { t: 'typing', from: peer.cid, name: peer.user.name }, peer.ws) },
    comment ({ roomId, peer }, m) {
      const body = text(m.text, 1000)
      if (!body || !talkLimit(peer.user.id)) return
      const parent = m.parent ? db.get('SELECT id, file_id, anchor, line FROM comments WHERE id = ? AND room_id = ?', m.parent, roomId) : null
      const fileId = parent?.file_id ?? text(m.fileId, 32)
      if (!fileId) return
      db.run('INSERT INTO comments (room_id, file_id, anchor, line, parent, user_id, name, color, text, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        roomId, fileId, parent?.anchor ?? text(m.anchor, 200), parent?.line ?? num(m.line), parent?.id ?? null, peer.user.id, peer.user.name, peer.user.color, body, Date.now())
      broadcast(roomId, { t: 'comments', comments: comments(roomId) })
    },
    resolve ({ roomId }, m) {
      db.run('UPDATE comments SET resolved = ? WHERE id = ? AND room_id = ?', m.resolved ? 1 : 0, num(m.id), roomId)
      broadcast(roomId, { t: 'comments', comments: comments(roomId) })
    },
    run: { edit: true, fn: (ctx, m) => run(ctx.roomId, ctx.room, ctx.peer, m) },
    stdin: {
      edit: true,
      fn ({ roomId, room }, m) {
        if (!room.run?.process || typeof m.data !== 'string') return
        const data = m.data.slice(0, 4000)
        room.run.process.write(data)
        output(roomId, 'in', data)
      },
    },
    eof: { edit: true, fn: ({ room }) => room.run?.process?.end() },
    stop: { edit: true, fn: ({ room }) => { if (room.run) { room.run.stopped = true; room.run.process?.stop() } } },
    save: {
      edit: true,
      fn: ({ roomId, peer }, m) => { if (talkLimit(peer.user.id)) snapshot(roomId, text(m.label, 80) || 'Saved version', peer.user.name) },
    },
    view ({ roomId, peer }, m) {
      const row = db.get('SELECT label, files FROM snapshots WHERE id = ? AND room_id = ?', num(m.id), roomId)
      if (row && talkLimit(peer.user.id)) send(peer.ws, { t: 'view', label: row.label, files: JSON.parse(row.files) })
    },
    restore: {
      edit: true,
      fn ({ roomId, peer }, m) {
        const row = db.get('SELECT files, created FROM snapshots WHERE id = ? AND room_id = ?', num(m.id), roomId)
        if (!row || !talkLimit(peer.user.id)) return
        snapshot(roomId, 'Before restore', peer.user.name)
        sync.withDoc(roomId, doc => restoreProject(doc, JSON.parse(row.files)))
        broadcast(roomId, { t: 'notice', text: `${peer.user.name} restored an earlier version.` })
      },
    },
    lock: {
      owner: true,
      fn ({ roomId }, m) {
        db.run('UPDATE rooms SET locked = ? WHERE id = ?', m.locked ? 1 : 0, roomId)
        broadcast(roomId, { t: 'lock', locked: !!m.locked })
      },
    },
    role: {
      owner: true,
      fn ({ roomId }, m) {
        if (!['editor', 'viewer'].includes(m.role)) return
        const changed = db.run("UPDATE members SET role = ? WHERE room_id = ? AND user_id = ? AND role != 'owner'", m.role, roomId, text(m.userId, 32)).changes
        if (!changed) return
        for (const [ws, p] of rooms.get(roomId).peers) if (p.user.id === m.userId) send(ws, { t: 'role', role: m.role })
        broadcast(roomId, { t: 'members', members: members(roomId) })
      },
    },
    kick: { owner: true, fn: ({ roomId }, m) => remove(roomId, text(m.userId, 32), true) },
    unban: {
      owner: true,
      fn ({ roomId }, m) {
        db.run('DELETE FROM members WHERE room_id = ? AND user_id = ? AND banned = 1', roomId, text(m.userId, 32))
        broadcast(roomId, { t: 'members', members: members(roomId) })
      },
    },
    voice ({ roomId, peer }, m) {
      peer.voice = !!m.on
      broadcast(roomId, { t: 'peers', peers: peersOf(roomId) })
    },
    signal ({ roomId, peer }, m) {
      for (const [ws, p] of rooms.get(roomId).peers) if (p.cid === m.to && p.voice && peer.voice) send(ws, { t: 'signal', from: peer.cid, data: m.data })
    },
  }

  function remove (roomId, userId, ban) {
    const where = [roomId, userId]
    const changed = ban
      ? db.run("UPDATE members SET banned = 1 WHERE room_id = ? AND user_id = ? AND role != 'owner'", ...where).changes
      : db.run("DELETE FROM members WHERE room_id = ? AND user_id = ? AND role != 'owner' AND banned = 0", ...where).changes
    if (!changed) return false
    for (const [ws, p] of rooms.get(roomId)?.peers ?? []) if (p.user.id === userId) { send(ws, { t: 'kicked' }); ws.close(4001) }
    sync.kick(roomId, userId)
    broadcast(roomId, { t: 'members', members: members(roomId) })
    return true
  }

  function connect (ws, roomId, user) {
    let room = rooms.get(roomId)
    if (!room) rooms.set(roomId, room = { peers: new Map(), run: null, backlog: [] })
    const peer = { ws, user, cid: newId(), voice: false }
    room.peers.set(ws, peer)
    const flood = limiter(120, 3600)

    ws.on('message', async data => {
      if (!flood('m')) return
      try {
        const msg = JSON.parse(data)
        const role = roleOf(roomId, user.id)
        if (!role) return ws.close(4001)
        if (!Object.hasOwn(handlers, msg.t)) return
        const handler = handlers[msg.t]
        if (handler.owner && role !== 'owner') return send(ws, { t: 'error', text: 'Only the room owner can do that.' })
        if (handler.edit && !canEdit(role)) return send(ws, { t: 'error', text: 'Viewers cannot do that.' })
        await (handler.fn ?? handler)({ roomId, room, peer }, msg)
      } catch (error) {
        console.error('room message failed:', error.message)
      }
    })

    ws.on('close', () => {
      room.peers.delete(ws)
      broadcast(roomId, { t: 'ptr', from: peer.cid, gone: true })
      broadcast(roomId, { t: 'peers', peers: peersOf(roomId) })
      if (!room.peers.size && !room.run) rooms.delete(roomId)
    })

    const hello = async () => {
      // Wait first, then read everything in one go, so nothing posted meanwhile is overwritten by a stale copy.
      const runner = await runnerStatus()
      const role = roleOf(roomId, user.id)
      if (!role) return
      const { locked, name } = db.get('SELECT locked, name FROM rooms WHERE id = ?', roomId)
      send(ws, {
        t: 'hello', cid: peer.cid, role, name, locked: !!locked,
        members: members(roomId), chat: chat(roomId), comments: comments(roomId), snapshots: snapshots(roomId),
        backlog: room.backlog, running: room.run && { file: room.run.file, by: room.run.by },
        runner, ice: JSON.parse(process.env.ICE_SERVERS || '[]'), peers: peersOf(roomId),
      })
    }
    hello().then(() => {
      broadcast(roomId, { t: 'peers', peers: peersOf(roomId) })
      broadcast(roomId, { t: 'members', members: members(roomId) })
    })
  }

  return {
    connect, roleOf, canEdit, remove,
    drop (roomId) {
      rooms.get(roomId)?.run?.process?.stop()
      for (const ws of rooms.get(roomId)?.peers.keys() ?? []) { send(ws, { t: 'kicked' }); ws.close(4001) }
    },
    close () {
      clearInterval(timer)
      autoSave()
      for (const room of rooms.values()) room.run?.process?.stop()
    },
  }
}
