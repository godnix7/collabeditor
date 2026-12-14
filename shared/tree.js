// The project model, shared by the server, the browser and the tests.
// files: Y.Map<id, Y.Map{name, parent, type}>   contents: Y.Map<id, Y.Text>
// Files are keyed by a stable id, so rename and move never touch the text.
import * as Y from 'yjs'

export const nameOk = name => typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9 _.-]{0,63}$|^\.[A-Za-z0-9_-][A-Za-z0-9 _.-]{0,62}$/.test(name) && !name.endsWith(' ') && !name.endsWith('.')

export const newId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')

export const filesMap = doc => doc.getMap('files')
export const textOf = (doc, id) => doc.getMap('contents').get(id)

export function addNode (doc, { id = newId(), name, parent = '', type = 'file', content = '' }) {
  doc.transact(() => {
    filesMap(doc).set(id, new Y.Map(Object.entries({ name, parent, type })))
    if (type === 'file') doc.getMap('contents').set(id, new Y.Text(content))
  })
  return id
}

// Returns {id -> {id, name, parent, type, path}}. Two people can concurrently move A into B and B into A,
// or delete a folder while someone adds to it, so broken parents are shown at the top level.
export function readTree (doc) {
  const nodes = new Map()
  for (const [id, m] of filesMap(doc)) {
    const name = nameOk(m.get('name')) ? m.get('name') : `file-${id.slice(0, 4)}`
    nodes.set(id, { id, name, parent: m.get('parent') || '', type: m.get('type') === 'folder' ? 'folder' : 'file' })
  }
  for (const node of [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const seen = new Set([node.id])
    let p = node.parent
    while (p) {
      const parent = nodes.get(p)
      if (!parent || parent.type !== 'folder' || seen.has(p)) { node.parent = ''; break }
      seen.add(p)
      p = parent.parent
    }
  }
  const taken = new Set()
  const pathOf = node => {
    if (node.path) return node.path
    const base = node.parent ? pathOf(nodes.get(node.parent)) + '/' : ''
    let path = base + node.name
    for (let n = 2; taken.has(path); n++) path = base + node.name.replace(/(\.[^.]*)?$/, ext => ` (${n})${ext}`)
    taken.add(path)
    return (node.path = path)
  }
  for (const node of [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) pathOf(node)
  return nodes
}

export function descendants (nodes, id) {
  const out = []
  for (const node of nodes.values()) {
    for (let p = node.parent; p; p = nodes.get(p).parent) {
      if (p === id) { out.push(node.id); break }
    }
  }
  return out
}

export function canMove (nodes, id, parent) {
  if (!nodes.has(id) || id === parent) return false
  if (parent && nodes.get(parent)?.type !== 'folder') return false
  return nodes.get(id).parent !== parent && !descendants(nodes, id).includes(parent)
}

export function removeNode (doc, id) {
  const ids = [id, ...descendants(readTree(doc), id)]
  doc.transact(() => {
    for (const i of ids) {
      filesMap(doc).delete(i)
      doc.getMap('contents').delete(i)
    }
  })
}

// Plain-data copy of the project, used for snapshots, runs and zip download.
export function exportProject (doc) {
  return [...readTree(doc).values()].map(n => ({ ...n, content: n.type === 'file' ? String(textOf(doc, n.id) ?? '') : '' }))
}

// Replace only the middle that differs, so cursors outside the change stay put.
export function replaceText (ytext, next) {
  const now = ytext.toString()
  if (now === next) return
  let start = 0
  while (start < now.length && start < next.length && now[start] === next[start]) start++
  let end = 0
  while (end < now.length - start && end < next.length - start && now[now.length - 1 - end] === next[next.length - 1 - end]) end++
  ytext.delete(start, now.length - start - end)
  ytext.insert(start, next.slice(start, next.length - end))
}

// Restore is a normal forward edit, so clients holding newer state cannot merge it away.
export function restoreProject (doc, saved) {
  doc.transact(() => {
    const keep = new Set(saved.map(n => n.id))
    for (const id of [...filesMap(doc).keys()]) {
      if (!keep.has(id)) {
        filesMap(doc).delete(id)
        doc.getMap('contents').delete(id)
      }
    }
    for (const n of saved) {
      const meta = filesMap(doc).get(n.id)
      if (!meta) { addNode(doc, n); continue }
      for (const key of ['name', 'parent', 'type']) if (meta.get(key) !== n[key]) meta.set(key, n[key])
      if (n.type === 'file') replaceText(textOf(doc, n.id), n.content)
    }
  })
}

// Makes the project match a list of {path, content}, keeping ids (and so open tabs and cursors) where paths match.
// Used after git checkout and clone. Folders that end up empty are removed unless keepFolders is set.
export function importFiles (doc, files, { keepFolders = false } = {}) {
  doc.transact(() => {
    const nodes = readTree(doc)
    const byPath = new Map([...nodes.values()].map(n => [n.path, n]))
    const keep = new Set()
    const folder = path => {
      if (!path) return ''
      keep.add(path)
      const found = byPath.get(path)
      if (found?.type === 'folder') return found.id
      const parent = folder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
      const id = addNode(doc, { name: path.split('/').pop(), parent, type: 'folder' })
      byPath.set(path, { id, type: 'folder' })
      return id
    }
    for (const f of files) {
      keep.add(f.path)
      const found = byPath.get(f.path)
      if (found?.type === 'file' && textOf(doc, found.id)) replaceText(textOf(doc, found.id), f.content)
      else {
        const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''
        addNode(doc, { name: f.path.split('/').pop(), parent: folder(dir), content: f.content })
      }
      folder(f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '')
    }
    for (const n of nodes.values()) {
      if (keep.has(n.path) || (keepFolders && n.type === 'folder')) continue
      filesMap(doc).delete(n.id)
      doc.getMap('contents').delete(n.id)
    }
  })
}
