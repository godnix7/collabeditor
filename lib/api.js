// JSON API: accounts, rooms and invites.
import { newId } from '../shared/tree.js'
import { checkPassword, hashPassword, limiter, sha256, sign, token, verify } from './auth.js'
import { sendResetLink } from './mail.js'

const COOKIE = 'coderoom'
// Every colour carries white text at small sizes, so each must reach 4.5:1 against white (tested).
export const COLORS = ['#2f66c4', '#0b7561', '#b0562a', '#8250c4', '#a9345f', '#4d7c1f', '#0b7285', '#8a6d00']

class HttpError extends Error {
  constructor (status, message) { super(message); this.status = status }
}
const fail = (status, message) => { throw new HttpError(status, message) }

const str = (value, what, min, max) => {
  if (typeof value !== 'string') fail(400, `${what} is required.`)
  const s = value.trim()
  if (s.length < min || s.length > max) fail(400, `${what} must be ${min} to ${max} characters.`)
  return s
}
const email = value => {
  const s = str(value, 'Email', 3, 120).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(400, 'Enter a valid email address.')
  return s
}
const password = value => {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) fail(400, 'Password must be at least 8 characters.')
  return value
}
const publicUser = u => ({ id: u.id, email: u.email, name: u.name, color: u.color, settings: JSON.parse(u.settings) })

export function createApi ({ db, secret, hub, sync, secure }) {
  const authLimit = limiter(Number(process.env.AUTH_BURST) || 20, 20)
  const apiLimit = limiter(120, 600)

  function userOf (req) {
    const jwt = String(req.headers.cookie ?? '').split('; ').find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
    const data = jwt && verify(jwt, secret)
    const user = data && db.get('SELECT * FROM users WHERE id = ?', data.sub)
    return user && user.version === data.ver ? user : null
  }
  const cookie = (value, age) => `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`
  const session = (res, user) => res.setHeader('Set-Cookie', cookie(sign({ sub: user.id, ver: user.version }, secret), 7 * 86400))

  const roomFor = (user, id) => {
    const room = db.get(`SELECT r.*, m.role FROM rooms r JOIN members m ON m.room_id = r.id
      WHERE r.id = ? AND m.user_id = ? AND m.banned = 0`, id, user.id)
    return room ?? fail(404, 'Room not found, or you do not have access.')
  }
  const owned = (user, id) => {
    const room = roomFor(user, id)
    return room.role === 'owner' ? room : fail(403, 'Only the room owner can do that.')
  }

  const open = {
    async 'POST signup' ({ body, res }) {
      const user = {
        id: newId(), email: email(body.email), name: str(body.name, 'Name', 1, 32),
        color: COLORS[db.get('SELECT COUNT(*) AS n FROM users').n % COLORS.length],
        pass: await hashPassword(password(body.password)), version: 0, settings: '{}',
      }
      if (db.get('SELECT 1 FROM users WHERE email = ?', user.email)) fail(409, 'That email already has an account.')
      db.run('INSERT INTO users (id, email, name, color, pass, created) VALUES (?, ?, ?, ?, ?, ?)', user.id, user.email, user.name, user.color, user.pass, Date.now())
      session(res, user)
      return { user: publicUser(user) }
    },
    async 'POST login' ({ body, res }) {
      const user = db.get('SELECT * FROM users WHERE email = ?', email(body.email))
      if (!user || !await checkPassword(String(body.password ?? ''), user.pass)) fail(401, 'Wrong email or password.')
      session(res, user)
      return { user: publicUser(user) }
    },
    'POST logout' ({ res }) {
      res.setHeader('Set-Cookie', cookie('', 0))
      return {}
    },
    'GET me' ({ req }) {
      const user = userOf(req)
      return { user: user && publicUser(user) }
    },
    async 'POST forgot' ({ body }) {
      const user = db.get('SELECT * FROM users WHERE email = ?', email(body.email))
      if (user) {
        const code = token()
        db.run('DELETE FROM resets WHERE user_id = ? OR expires < ?', user.id, Date.now())
        db.run('INSERT INTO resets (hash, user_id, expires) VALUES (?, ?, ?)', sha256(code), user.id, Date.now() + 3600_000)
        // The link is built from APP_URL, never from the Host header, which a caller controls.
        sendResetLink(user.email, `/reset?token=${code}`).catch(error => console.error('mail failed:', error.message))
      }
      return {} // same answer either way, so this cannot be used to find accounts
    },
    async 'POST reset' ({ body }) {
      const hash = await hashPassword(password(body.password))
      const row = db.get('SELECT * FROM resets WHERE hash = ? AND expires > ?', sha256(String(body.token ?? '')), Date.now())
      if (!row) fail(400, 'This reset link is invalid or has expired.')
      db.run('UPDATE users SET pass = ?, version = version + 1 WHERE id = ?', hash, row.user_id)
      db.run('DELETE FROM resets WHERE user_id = ?', row.user_id)
      return {}
    },
  }

  const signedIn = {
    'PATCH me' ({ user, body }) {
      const name = body.name === undefined ? user.name : str(body.name, 'Name', 1, 32)
      const color = body.color === undefined ? user.color : COLORS.includes(body.color) ? body.color : fail(400, 'Pick one of the listed colours.')
      const s = { ...JSON.parse(user.settings) }
      const next = body.settings ?? {}
      if (['dark', 'light'].includes(next.theme)) s.theme = next.theme
      if ([12, 13, 14, 16, 18].includes(next.fontSize)) s.fontSize = next.fontSize
      if ([2, 4, 8].includes(next.tabSize)) s.tabSize = next.tabSize
      for (const key of ['minimap', 'wordWrap', 'pointers']) if (typeof next[key] === 'boolean') s[key] = next[key]
      db.run('UPDATE users SET name = ?, color = ?, settings = ? WHERE id = ?', name, color, JSON.stringify(s), user.id)
      return { user: publicUser({ ...user, name, color, settings: JSON.stringify(s) }) }
    },
    async 'POST password' ({ user, body, res }) {
      if (!await checkPassword(String(body.current ?? ''), user.pass)) fail(403, 'Current password is wrong.')
      db.run('UPDATE users SET pass = ?, version = version + 1 WHERE id = ?', await hashPassword(password(body.password)), user.id)
      session(res, { id: user.id, version: user.version + 1 })
      return {}
    },
    'GET colors': () => ({ colors: COLORS }),
    'GET rooms': ({ user }) => ({
      rooms: db.all(`SELECT r.id, r.name, r.locked, r.updated, m.role, m.seen, u.name AS owner,
        (SELECT COUNT(*) FROM members x WHERE x.room_id = r.id AND x.banned = 0) AS members
        FROM rooms r JOIN members m ON m.room_id = r.id JOIN users u ON u.id = r.owner
        WHERE m.user_id = ? AND m.banned = 0 ORDER BY m.seen DESC`, user.id),
    }),
    'POST rooms' ({ user, body }) {
      const name = str(body.name, 'Room name', 1, 60)
      if (db.get('SELECT COUNT(*) AS n FROM rooms WHERE owner = ?', user.id).n >= 50) fail(400, 'Room limit reached (50). Delete one first.')
      const id = newId()
      db.run('INSERT INTO rooms (id, name, owner, created, updated) VALUES (?, ?, ?, ?, ?)', id, name, user.id, Date.now(), Date.now())
      db.run("INSERT INTO members (room_id, user_id, role, seen) VALUES (?, ?, 'owner', ?)", id, user.id, Date.now())
      return { id }
    },
    'POST join' ({ user, body }) {
      // Accepts a bare invite code or a whole invite link.
      const code = str(body.code, 'Invite code', 4, 300).split('/').pop()
      const invite = db.get('SELECT * FROM invites WHERE code = ?', code)
      if (!invite) fail(404, 'That invite is not valid.')
      const member = db.get('SELECT * FROM members WHERE room_id = ? AND user_id = ?', invite.room_id, user.id)
      if (member?.banned) fail(403, 'You were removed from this room.')
      if (!member) {
        if (db.get('SELECT locked FROM rooms WHERE id = ?', invite.room_id).locked) fail(403, 'This room is locked. Ask the owner to unlock it.')
        db.run('INSERT INTO members (room_id, user_id, role, seen) VALUES (?, ?, ?, ?)', invite.room_id, user.id, invite.role, Date.now())
      }
      return { id: invite.room_id }
    },
    'GET rooms/:id' ({ user, id }) {
      const room = roomFor(user, id)
      db.run('UPDATE members SET seen = ? WHERE room_id = ? AND user_id = ?', Date.now(), id, user.id)
      return { id, name: room.name, role: room.role, locked: !!room.locked }
    },
    'PATCH rooms/:id' ({ user, id, body }) {
      owned(user, id)
      db.run('UPDATE rooms SET name = ? WHERE id = ?', str(body.name, 'Room name', 1, 60), id)
      return {}
    },
    'DELETE rooms/:id' ({ user, id }) {
      owned(user, id)
      hub.drop(id)
      sync.drop(id)
      db.run('DELETE FROM rooms WHERE id = ?', id)
      return {}
    },
    'POST rooms/:id/leave' ({ user, id }) {
      if (roomFor(user, id).role === 'owner') fail(400, 'The owner cannot leave. Delete the room instead.')
      hub.remove(id, user.id, false)
      return {}
    },
    'POST rooms/:id/invite' ({ user, id, body }) {
      const room = roomFor(user, id)
      if (room.role === 'viewer') fail(403, 'Viewers cannot invite people.')
      const role = body.role === 'viewer' ? 'viewer' : 'editor'
      let code = db.get('SELECT code FROM invites WHERE room_id = ? AND role = ?', id, role)?.code
      if (!code || (body.fresh && room.role === 'owner')) {
        db.run('DELETE FROM invites WHERE room_id = ? AND role = ?', id, role)
        code = token(9)
        db.run('INSERT INTO invites (code, room_id, role) VALUES (?, ?, ?)', code, id, role)
      }
      return { code, role }
    },
  }

  async function readBody (req) {
    if (!String(req.headers['content-type']).startsWith('application/json')) fail(415, 'Send JSON.')
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 32 * 1024) fail(413, 'Request is too large.')
      chunks.push(chunk)
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks) || '{}')
      return body && typeof body === 'object' ? body : fail(400, 'Invalid request.')
    } catch { return fail(400, 'Invalid request.') }
  }

  async function handle (req, res, pathname, sameOrigin) {
    const reply = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data))
    try {
      const parts = pathname.split('/').slice(2)
      let id
      if (parts[0] === 'rooms' && parts[1]) { id = parts[1]; parts[1] = ':id' }
      const key = `${req.method} ${parts.join('/')}`
      const ip = req.socket.remoteAddress
      const isAuth = ['POST signup', 'POST login', 'POST forgot', 'POST reset', 'POST password', 'POST join'].includes(key)
      if (!(isAuth ? authLimit : apiLimit)(ip)) fail(429, 'Too many requests. Wait a minute and try again.')
      if (req.method !== 'GET' && !sameOrigin(req)) fail(403, 'Cross-site request refused.')
      const route = Object.hasOwn(open, key) ? open[key] : Object.hasOwn(signedIn, key) ? signedIn[key] : fail(404, 'Not found.')
      const user = Object.hasOwn(signedIn, key) ? userOf(req) ?? fail(401, 'Log in to continue.') : null
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req)
      reply(200, await route({ req, res, user, body, id }))
    } catch (error) {
      if (!error.status) console.error(error)
      reply(error.status ?? 500, { error: error.status ? error.message : 'Something went wrong on the server.' })
    }
  }

  return { handle, userOf }
}
