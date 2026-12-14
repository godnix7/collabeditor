// Git for a room. The repository lives on the server (data/git/<room>); its working tree is the shared
// project, written to disk before each command. Checkout and clone write the result back into the project.
import dns from 'node:dns/promises'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import git from 'isomorphic-git'
import http from 'isomorphic-git/http/node'
import { exportProject, importFiles, nameOk } from '../shared/tree.js'

const MAX_CLONE_BYTES = 20 * 1024 * 1024
const MAX_FILE_BYTES = 1024 * 1024
const branchOk = name => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,60}$/.test(name) && !name.includes('..') && !name.endsWith('.lock') && !name.endsWith('/')

class GitError extends Error {}
const fail = message => { throw new GitError(message) }

// Paths inside the repository, never "." or ".." or the .git folder.
function walk (dir, base = '') {
  const out = []
  for (const entry of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (rel === '.git') continue
    if (entry.isDirectory()) out.push(...walk(dir, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

// Files a project cannot hold (binary, very large, odd names) are left in the repository untouched.
const projectCanHold = (dir, rel) => {
  const buffer = fs.readFileSync(path.join(dir, rel))
  return buffer.length <= MAX_FILE_BYTES && !buffer.includes(0) && rel.split('/').every(nameOk)
}

function writeTree (dir, files) {
  const wanted = new Map(files.filter(f => f.type === 'file').map(f => [f.path, f.content]))
  for (const rel of walk(dir)) if (!wanted.has(rel) && projectCanHold(dir, rel)) fs.rmSync(path.join(dir, rel))
  for (const [rel, content] of wanted) {
    const file = path.join(dir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) fs.writeFileSync(file, content)
  }
}

function readTree (dir) {
  const files = []
  let skipped = 0
  for (const rel of walk(dir)) {
    const buffer = fs.readFileSync(path.join(dir, rel))
    if (!projectCanHold(dir, rel)) { skipped++; continue }
    files.push({ path: rel, content: buffer.toString('utf8') })
  }
  return { files, skipped }
}

// Blocks clones from this machine's own network unless allowed (tests and local setups).
// shortcut: checks the address once; a DNS rebinding attack could still switch it. Use an egress proxy for a public server.
async function checkRemote (url) {
  let parsed
  try { parsed = new URL(url) } catch { fail('Enter a full https:// address.') }
  if (!['https:', 'http:'].includes(parsed.protocol)) fail('Only http(s) addresses can be cloned.')
  if (parsed.username || parsed.password) fail('Remove the user name and password from the address.')
  if (process.env.GIT_ALLOW_PRIVATE === '1') return
  if (parsed.protocol !== 'https:') fail('Only https:// addresses can be cloned.')
  const { address } = await dns.lookup(parsed.hostname).catch(() => fail('That host could not be found.'))
  const v4 = net.isIPv4(address) ? address.split('.').map(Number) : null
  const local = v4
    ? v4[0] === 10 || v4[0] === 127 || v4[0] === 0 || (v4[0] === 169 && v4[1] === 254) || (v4[0] === 172 && v4[1] >= 16 && v4[1] < 32) || (v4[0] === 192 && v4[1] === 168) || (v4[0] === 100 && v4[1] >= 64 && v4[1] < 128)
    : /^(::1?$|f[cd]|fe80)/i.test(address)
  if (local) fail('Cloning from local network addresses is not allowed.')
}

const short = oid => oid.slice(0, 7)

export function createGit (root, sync) {
  const queues = new Map() // one command at a time per room
  const dirOf = room => path.join(root, room)
  const ready = dir => fs.existsSync(path.join(dir, '.git'))

  const serial = (room, fn) => {
    const run = (queues.get(room) ?? Promise.resolve()).catch(() => {}).then(fn)
    queues.set(room, run)
    return run
  }

  async function headOid (dir) {
    try { return await git.resolveRef({ fs, dir, ref: 'HEAD' }) } catch { return null }
  }

  async function status (room) {
    const dir = dirOf(room)
    if (!ready(dir)) return { ready: false }
    writeTree(dir, sync.withDoc(room, exportProject))
    const head = await headOid(dir)
    const rows = []
    for (const [file, h, w, s] of await git.statusMatrix({ fs, dir })) {
      const staged = h === 0 ? (s === 2 || s === 3 ? 'A' : null) : s === 0 ? 'D' : s === 1 ? null : 'M'
      const unstaged = s === 0 ? (w ? 'U' : null) : w === 0 ? 'D' : (s === 3 || (w === 2 && s !== 2) ? 'M' : null)
      if (staged || unstaged) rows.push({ path: file, staged, unstaged })
    }
    const branch = await git.currentBranch({ fs, dir }) ?? 'detached'
    return { ready: true, branch, branches: await git.listBranches({ fs, dir }), head: head && short(head), changes: rows }
  }

  async function log (room) {
    const dir = dirOf(room)
    if (!ready(dir) || !await headOid(dir)) return []
    return (await git.log({ fs, dir, depth: 100 })).map(c => ({
      oid: c.oid, short: short(c.oid), message: c.commit.message.trim(), author: c.commit.author.name, time: c.commit.author.timestamp * 1000,
    }))
  }

  async function blob (dir, oid, file) {
    try { return Buffer.from((await git.readBlob({ fs, dir, oid, filepath: file })).blob).toString('utf8') } catch { return null }
  }

  // The project after a checkout or clone: the tree on disk replaces the shared files.
  function load (room, dir) {
    const { files, skipped } = readTree(dir)
    sync.withDoc(room, doc => importFiles(doc, files))
    return skipped
  }

  const ops = {
    status,
    log,
    async init (room) {
      const dir = dirOf(room)
      if (ready(dir)) fail('This room already has a repository.')
      fs.mkdirSync(dir, { recursive: true })
      await git.init({ fs, dir, defaultBranch: 'main' })
      return status(room)
    },
    async stage (room, { paths }) {
      const dir = dirOf(room)
      const changes = (await status(room)).changes ?? []
      for (const file of paths) {
        const row = changes.find(c => c.path === file)
        if (!row?.unstaged) continue
        if (row.unstaged === 'D') await git.remove({ fs, dir, filepath: file })
        else await git.add({ fs, dir, filepath: file })
      }
      return status(room)
    },
    async unstage (room, { paths }) {
      const dir = dirOf(room)
      const head = await headOid(dir)
      for (const file of paths) {
        if (head && await blob(dir, head, file) !== null) await git.resetIndex({ fs, dir, filepath: file })
        else await git.remove({ fs, dir, filepath: file })
      }
      return status(room)
    },
    // Puts the committed version of a file back into the project (or removes a new file).
    async discard (room, { paths }) {
      const dir = dirOf(room)
      const head = await headOid(dir)
      const files = sync.withDoc(room, exportProject).filter(f => f.type === 'file').map(f => ({ path: f.path, content: f.content }))
      for (const file of paths) {
        const old = head ? await blob(dir, head, file) : null
        const at = files.findIndex(f => f.path === file)
        if (old === null) { if (at >= 0) files.splice(at, 1) } else if (at >= 0) files[at].content = old
        else files.push({ path: file, content: old })
        if (head && old !== null) await git.resetIndex({ fs, dir, filepath: file })
      }
      sync.withDoc(room, doc => importFiles(doc, files, { keepFolders: true }))
      return status(room)
    },
    async commit (room, { message }, user) {
      const dir = dirOf(room)
      const now = await status(room)
      if (!now.changes.some(c => c.staged)) fail('Stage some changes first.')
      if (!message?.trim()) fail('Write a commit message.')
      // A no-reply address, so members' emails are never written into history.
      const author = { name: user.name, email: `${user.id}@users.coderoom.invalid` }
      await git.commit({ fs, dir, message: message.trim().slice(0, 2000), author })
      return status(room)
    },
    async branch (room, { name }) {
      const dir = dirOf(room)
      if (!branchOk(name)) fail('Use letters, numbers, ".", "-", "_" and "/" for branch names.')
      if (!await headOid(dir)) fail('Make a first commit before creating branches.')
      if ((await git.listBranches({ fs, dir })).includes(name)) fail('A branch with that name already exists.')
      // The new branch starts at the current commit, so uncommitted changes simply carry over.
      await git.branch({ fs, dir, ref: name, checkout: true })
      return status(room)
    },
    async checkout (room, { name }) {
      const dir = dirOf(room)
      if (!(await git.listBranches({ fs, dir })).includes(name)) fail('No such branch.')
      if ((await status(room)).changes.some(c => c.staged || (c.unstaged && c.unstaged !== 'U'))) fail('Commit or discard your changes before switching branches.')
      await git.checkout({ fs, dir, ref: name })
      load(room, dir)
      return status(room)
    },
    async diff (room, { path: file }) {
      const dir = dirOf(room)
      const head = await headOid(dir)
      const now = sync.withDoc(room, exportProject).find(f => f.type === 'file' && f.path === file)
      return { path: file, before: head ? await blob(dir, head, file) ?? '' : '', after: now?.content ?? '' }
    },
    async show (room, { oid }) {
      const dir = dirOf(room)
      if (!/^[0-9a-f]{40}$/.test(oid ?? '')) fail('Unknown commit.')
      const { commit } = await git.readCommit({ fs, dir, oid })
      const parent = commit.parent[0]
      const files = []
      await git.walk({
        fs, dir,
        trees: [git.TREE({ ref: oid }), ...(parent ? [git.TREE({ ref: parent })] : [])],
        map: async (file, [now, before]) => {
          if (file === '.' || files.length >= 50) return
          const [nowType, beforeType] = [await now?.type(), await before?.type()]
          if (nowType === 'tree' || beforeType === 'tree') return true
          const [a, b] = [await now?.oid(), await before?.oid()]
          if (a === b) return
          const text = async entry => entry ? Buffer.from(await entry.content()).toString('utf8') : ''
          files.push({ path: file, before: await text(before), after: await text(now) })
        },
      })
      return { oid, message: commit.message.trim(), author: commit.author.name, time: commit.author.timestamp * 1000, files }
    },
    async clone (room, { url }) {
      const dir = dirOf(room)
      if (ready(dir)) fail('This room already has a repository.')
      await checkRemote(url)
      const tmp = `${dir}.clone-${Date.now()}`
      try {
        // shortcut: the size is checked after download (depth 50 limits it); stream-count bytes if abuse becomes a problem.
        await git.clone({ fs, http, dir: tmp, url, depth: 50, singleBranch: true })
        const size = walk(tmp).reduce((n, rel) => n + fs.statSync(path.join(tmp, rel)).size, 0)
        if (size > MAX_CLONE_BYTES) fail('That repository is too large (20 MB limit).')
        fs.rmSync(dir, { recursive: true, force: true })
        fs.renameSync(tmp, dir)
      } catch (error) {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
        if (error instanceof GitError) throw error
        fail(`Clone failed: ${error.message.split('\n')[0]}`)
      }
      const skipped = load(room, dir)
      return { ...await status(room), skipped }
    },
  }

  return {
    // Runs one command; mutating ones are marked so the caller can check the role.
    run: (room, op, args, user) => {
      if (!Object.hasOwn(ops, op)) fail('Unknown git command.')
      return serial(room, () => ops[op](room, args ?? {}, user))
    },
    writes: new Set(['init', 'stage', 'unstage', 'discard', 'commit', 'branch', 'checkout', 'clone']),
    GitError,
    remove: room => fs.rmSync(dirOf(room), { recursive: true, force: true }),
  }
}
