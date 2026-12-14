// Yjs sync server: one Y.Doc per open room, stored in SQLite.
// Written here (instead of the stock server) so viewers can be made read-only at the socket.
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { addNode, filesMap } from '../shared/tree.js'

const SYNC = 0
const AWARENESS = 1
const QUERY_AWARENESS = 3
const MAX_DOC_BYTES = 8 * 1024 * 1024

const WELCOME = `// Welcome to CodeRoom. Everyone in this room edits this file together.
const name = 'world'
console.log(\`Hello, \${name}!\`)
`

export function createSync (db) {
  const docs = new Map() // room id -> {doc, awareness, conns: Map<ws, Set<clientID>>, timer}

  const save = (id, room) => {
    clearTimeout(room.timer)
    room.timer = null
    const state = Y.encodeStateAsUpdate(room.doc)
    room.size = state.length
    db.run('INSERT INTO docs (room_id, state) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM rooms WHERE id = ?) ON CONFLICT(room_id) DO UPDATE SET state = excluded.state', id, state, id)
    db.run('UPDATE rooms SET updated = ? WHERE id = ?', Date.now(), id)
  }

  const send = (ws, encoder) => { if (ws.readyState === 1) ws.send(encoding.toUint8Array(encoder)) }
  const message = (type, write) => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, type)
    write(encoder)
    return encoder
  }

  function open (id) {
    let room = docs.get(id)
    if (room) return room
    const doc = new Y.Doc()
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState(null)
    room = { doc, awareness, conns: new Map(), timer: null, size: 0, dirty: false }
    docs.set(id, room)

    const row = db.get('SELECT state FROM docs WHERE room_id = ?', id)
    if (row) {
      Y.applyUpdate(doc, row.state)
      room.size = row.state.length
    } else {
      // Created on the server only, so two clients can never create it twice.
      addNode(doc, { name: 'main.js', content: WELCOME })
    }

    doc.on('update', (update, origin) => {
      room.dirty = true
      room.timer ??= setTimeout(save, 500, id, room)
      const encoder = message(SYNC, e => syncProtocol.writeUpdate(e, update))
      for (const ws of room.conns.keys()) if (ws !== origin) send(ws, encoder)
    })
    awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = [...added, ...updated, ...removed]
      room.conns.get(origin)?.forEach(c => removed.includes(c) && room.conns.get(origin).delete(c))
      added.forEach(c => room.conns.get(origin)?.add(c))
      const encoder = message(AWARENESS, e => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(awareness, changed)))
      for (const ws of room.conns.keys()) send(ws, encoder)
    })
    if (!row) save(id, room)
    return room
  }

  // Nobody may change or remove another connection's cursor. (y-websocket echoes others' states back.)
  function ownEntries (room, ws, update) {
    const decoder = decoding.createDecoder(update)
    const taken = new Set([...room.conns].flatMap(([other, ids]) => other === ws ? [] : [...ids]))
    const kept = []
    for (let n = decoding.readVarUint(decoder); n > 0; n--) {
      const entry = [decoding.readVarUint(decoder), decoding.readVarUint(decoder), decoding.readVarString(decoder)]
      if (!taken.has(entry[0])) kept.push(entry)
    }
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, kept.length)
    for (const [client, clock, state] of kept) {
      encoding.writeVarUint(encoder, client)
      encoding.writeVarUint(encoder, clock)
      encoding.writeVarString(encoder, state)
    }
    return encoding.toUint8Array(encoder)
  }

  function connect (ws, id, user, canWrite) {
    const room = open(id)
    room.conns.set(ws, new Set())
    ws.userId = user.id
    ws.binaryType = 'arraybuffer'

    // A dropped update would make copies differ silently, so a flood closes the socket; the client resyncs.
    let budget = 600
    const refill = setInterval(() => { budget = Math.min(600, budget + 100) }, 1000)
    ws.on('close', () => clearInterval(refill))
    ws.on('message', data => {
      if (--budget < 0) return ws.close(1008)
      try {
        const decoder = decoding.createDecoder(new Uint8Array(data))
        const type = decoding.readVarUint(decoder)
        if (type === SYNC) {
          const reply = encoding.createEncoder()
          encoding.writeVarUint(reply, SYNC)
          const step = decoding.readVarUint(decoder)
          if (step === syncProtocol.messageYjsSyncStep1) {
            syncProtocol.readSyncStep1(decoder, reply, room.doc)
            send(ws, reply)
          } else if (canWrite() && room.size < MAX_DOC_BYTES) {
            // step2 and update both carry changes: viewers' changes are dropped here.
            Y.applyUpdate(room.doc, decoding.readVarUint8Array(decoder), ws)
          }
        } else if (type === AWARENESS) {
          // A client may not claim to be someone else.
          const update = awarenessProtocol.modifyAwarenessUpdate(ownEntries(room, ws, decoding.readVarUint8Array(decoder)),
            state => state && { ...state, user: { id: user.id, name: user.name, color: user.color } })
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws)
        } else if (type === QUERY_AWARENESS) {
          send(ws, message(AWARENESS, e => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...room.awareness.getStates().keys()]))))
        }
      } catch (error) {
        console.error('bad sync message', error.message)
        ws.close(1003)
      }
    })

    ws.on('close', () => {
      const owned = room.conns.get(ws)
      room.conns.delete(ws)
      awarenessProtocol.removeAwarenessStates(room.awareness, [...owned ?? []], null)
      if (!room.conns.size && docs.get(id) === room) {
        save(id, room)
        room.doc.destroy()
        docs.delete(id)
      }
    })

    send(ws, message(SYNC, e => syncProtocol.writeSyncStep1(e, room.doc)))
    if (room.awareness.getStates().size) {
      send(ws, message(AWARENESS, e => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...room.awareness.getStates().keys()]))))
    }
  }

  return {
    connect,
    // Runs fn against the live document if the room is open, otherwise loads and stores it.
    withDoc (id, fn) {
      const loaded = docs.has(id)
      const room = open(id)
      const result = fn(room.doc, room)
      if (!loaded) {
        save(id, room)
        room.doc.destroy()
        docs.delete(id)
      }
      return result
    },
    openRooms: () => [...docs.entries()],
    hasFiles: doc => filesMap(doc).size > 0,
    kick (id, userId) { for (const ws of docs.get(id)?.conns.keys() ?? []) if (ws.userId === userId) ws.close(4001) },
    drop (id) {
      const room = docs.get(id)
      if (!room) return
      clearTimeout(room.timer)
      docs.delete(id)
      for (const ws of room.conns.keys()) ws.close(4001)
    },
    flush () { for (const [id, room] of docs) if (room.timer) save(id, room) },
  }
}
