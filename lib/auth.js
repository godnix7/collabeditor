import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const scrypt = promisify(crypto.scrypt)
const b64 = buffer => Buffer.from(buffer).toString('base64url')
export const sha256 = text => crypto.createHash('sha256').update(text).digest('hex')
export const token = (bytes = 24) => b64(crypto.randomBytes(bytes))

export async function hashPassword (password) {
  const salt = crypto.randomBytes(16)
  return `${b64(salt)}.${b64(await scrypt(password, salt, 64))}`
}

export async function checkPassword (password, stored) {
  const [salt, hash] = stored.split('.').map(part => Buffer.from(part, 'base64url'))
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), hash)
}

// The signing key is created once and kept beside the database, unless JWT_SECRET is set.
export function loadSecret (dir) {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET
  const file = path.join(dir, 'jwt-secret')
  if (!fs.existsSync(file)) fs.writeFileSync(file, token(48), { mode: 0o600 })
  return fs.readFileSync(file, 'utf8')
}

const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
const mac = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest()

export function sign (payload, secret, seconds = 7 * 86400) {
  const body = `${HEADER}.${b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + seconds }))}`
  return `${body}.${b64(mac(body, secret))}`
}

export function verify (jwt, secret) {
  const [header, payload, signature, extra] = String(jwt).split('.')
  if (header !== HEADER || !signature || extra !== undefined) return null
  const given = Buffer.from(signature, 'base64url')
  const real = mac(`${header}.${payload}`, secret)
  if (given.length !== real.length || !crypto.timingSafeEqual(given, real)) return null
  const data = JSON.parse(Buffer.from(payload, 'base64url'))
  return data.exp > Date.now() / 1000 ? data : null
}

// Token bucket per key: `burst` requests at once, then `perMinute`.
export function limiter (burst, perMinute) {
  const buckets = new Map()
  return key => {
    const now = Date.now()
    const b = buckets.get(key) ?? { left: burst, at: now }
    b.left = Math.min(burst, b.left + (now - b.at) * perMinute / 60000)
    b.at = now
    buckets.set(key, b)
    if (buckets.size > 10000) buckets.clear()
    if (b.left < 1) return false
    b.left--
    return true
  }
}
