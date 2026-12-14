// The explorer: folder tree with create, rename, delete, and drag to move.
import { addNode, canMove, filesMap, nameOk, readTree, removeNode } from '../../shared/tree.js'
import { ask, button, empty, h, icon, menu, toast } from '../ui.js'

export function createFiles (room, host) {
  const { doc } = room
  const collapsed = new Set()
  let editing = null // {id} to rename, or {parent, type} to create
  let drag = null

  const list = h('ul.tree', { 'aria-label': 'Project files' })
  const head = h('div.panel-head', null, h('h2', null, 'Explorer'),
    h('div.row', null,
      button('New file', { icon: 'FilePlus', iconOnly: true, kind: 'ghost', class: 'writes', onclick: () => create('', 'file') }),
      button('New folder', { icon: 'FolderPlus', iconOnly: true, kind: 'ghost', class: 'writes', onclick: () => create('', 'folder') }),
      button('Upload files', { icon: 'Upload', iconOnly: true, kind: 'ghost', class: 'writes', onclick: () => picker.click() }),
      button('Download as zip', { icon: 'Download', iconOnly: true, kind: 'ghost', onclick: () => room.actions.download() })))
  const picker = h('input', { type: 'file', multiple: true, hidden: true, 'aria-label': 'Upload files', onchange: () => { upload(picker.files, ''); picker.value = '' } })
  host.append(head, list, picker)

  // Files from this computer become project files (text only, up to 1 MB each).
  async function upload (fileList, parent) {
    if (!room.canEdit()) return
    const skipped = []
    let added = 0
    for (const file of [...fileList].slice(0, 50)) {
      const text = file.size <= 1024 * 1024 ? await file.text() : null
      if (text === null || text.includes('\0')) { skipped.push(file.name); continue }
      const base = file.name.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 56)
      if (!nameOk(base)) { skipped.push(file.name); continue }
      const nodes = readTree(doc)
      let name = base
      for (let n = 2; clash(nodes, parent, name); n++) name = base.replace(/(\.[^.]*)?$/, ext => ` (${n})${ext ?? ''}`)
      const id = addNode(doc, { name, parent, content: text })
      if (++added === 1) room.editor.show(id)
    }
    if (added) toast(`Added ${added} ${added === 1 ? 'file' : 'files'}.`)
    if (skipped.length) toast(`Skipped ${skipped.join(', ')}: only text files up to 1 MB can be added.`, 'err')
  }

  const sorted = (nodes, parent) => [...nodes.values()].filter(n => n.parent === parent)
    .sort((a, b) => Number(b.type === 'folder') - Number(a.type === 'folder') || a.name.localeCompare(b.name))

  const clash = (nodes, parent, name, except) => [...nodes.values()].some(n => n.parent === parent && n.id !== except && n.name.toLowerCase() === name.toLowerCase())

  function create (parent, type) {
    if (!room.canEdit()) return
    collapsed.delete(parent)
    editing = { parent, type }
    render()
  }

  function move (id, parent) {
    const nodes = readTree(doc)
    if (!room.canEdit() || !canMove(nodes, id, parent)) return
    if (clash(nodes, parent, nodes.get(id).name, id)) return toast('There is already an item with that name there.', 'err')
    filesMap(doc).get(id).set('parent', parent)
  }

  async function remove (node) {
    const ok = await ask(`Delete ${node.type}`, { message: `Delete “${node.path}”${node.type === 'folder' ? ' and everything in it' : ''}? You can bring it back from History.`, confirm: 'Delete', danger: true })
    if (!ok || !room.canEdit()) return
    room.actions.save(`Before deleting ${node.name}`)
    removeNode(doc, node.id)
  }

  async function moveDialog (node) {
    const nodes = readTree(doc)
    const folders = [{ id: '', path: 'Project root' }, ...[...nodes.values()].filter(n => n.type === 'folder')].filter(f => canMove(nodes, node.id, f.id))
    if (!folders.length) return toast('There is no other folder to move this to.')
    menu(list.querySelector(`[data-id="${node.id}"]`) ?? list, folders.map(f => ({ label: f.path, icon: 'Folder', run: () => move(node.id, f.id) })))
  }

  const actions = node => [
    node.type === 'folder' && { label: 'New file', icon: 'FilePlus', run: () => create(node.id, 'file') },
    node.type === 'folder' && { label: 'New folder', icon: 'FolderPlus', run: () => create(node.id, 'folder') },
    { label: 'Rename', icon: 'Pencil', run: () => { editing = { id: node.id }; render() } },
    { label: 'Move to', icon: 'FolderInput', run: () => moveDialog(node) },
    { label: 'Delete', icon: 'Trash2', danger: true, run: () => remove(node) },
  ]

  function nameInput (initial, depth, isFolder, commit) {
    let done = false
    const finish = save => {
      if (done) return
      done = true
      const name = input.value.trim()
      editing = null
      if (save && name && name !== initial) commit(name)
      render()
    }
    const input = h('input', {
      value: initial,
      maxlength: 64,
      'aria-label': isFolder ? 'Folder name' : 'File name',
      onkeydown: e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false) },
      onblur: () => finish(true),
    })
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(0, initial.lastIndexOf('.') > 0 ? initial.lastIndexOf('.') : initial.length)
    })
    const li = h('li.editing', null, icon(isFolder ? 'Folder' : 'File'), input)
    li.style.paddingLeft = `${8 + depth * 16}px`
    return li
  }

  const valid = (nodes, parent, name, except) => {
    if (!nameOk(name)) toast('Use letters, numbers, spaces, dots, - and _ only.', 'err')
    else if (clash(nodes, parent, name, except)) toast('That name is already used here.', 'err')
    else return room.canEdit()
    return false
  }

  function render () {
    // Do not rebuild under someone who is typing a name; the next change will redraw.
    if (editing && list.querySelector('input') === document.activeElement) return
    const nodes = readTree(doc)
    const active = room.editor?.active()
    const here = new Map() // file id -> colours of people in it
    for (const [client, state] of room.awareness.getStates()) {
      if (client !== doc.clientID && state.file && state.user) here.set(state.file, [...here.get(state.file) ?? [], state.user])
    }
    const rows = []
    const walk = (parent, depth) => {
      if (editing && editing.id === undefined && editing.parent === parent) {
        const { type } = editing
        rows.push(nameInput('', depth, type === 'folder', name => {
          if (!valid(readTree(doc), parent, name)) return
          const id = addNode(doc, { name, parent, type })
          if (type === 'file') room.editor.show(id)
        }))
      }
      for (const node of sorted(nodes, parent)) {
        const folder = node.type === 'folder'
        const shut = collapsed.has(node.id)
        if (editing?.id === node.id) {
          rows.push(nameInput(node.name, depth, folder, name => valid(readTree(doc), node.parent, name, node.id) && filesMap(doc).get(node.id)?.set('name', name)))
        } else {
          const open = () => {
            if (folder) { shut ? collapsed.delete(node.id) : collapsed.add(node.id); render(); list.querySelector(`[data-id="${node.id}"]`)?.focus() } else {
              room.editor.follow(room.editor.following()) // clicking a file ends follow mode
              room.editor.show(node.id)
              room.actions.closeDrawers()
            }
          }
          const main = h('button.tree-item', {
            type: 'button',
            'data-id': node.id,
            'aria-expanded': folder ? String(!shut) : null,
            title: node.path,
            onclick: open,
            onkeydown: e => {
              if (!room.canEdit()) return
              if (e.key === 'F2') { editing = { id: node.id }; render() }
              if (e.key === 'Delete') remove(node)
            },
          }, icon(folder ? (shut ? 'ChevronRight' : 'ChevronDown') : 'File', 14), folder ? icon('Folder') : '', h('span.name', null, node.name),
          (here.get(node.id) ?? []).map(u => { const dot = h('span.dot', { title: `${u.name} is here` }); dot.style.background = u.color; return dot }))
          main.style.paddingLeft = `${8 + depth * 16}px`
          const more = room.canEdit() && button(`Actions for ${node.name}`, { icon: 'Ellipsis', iconOnly: true, kind: 'ghost', class: 'more', onclick: e => menu(e.currentTarget, actions(node)) })
          rows.push(h(`li${node.id === active ? '.active' : ''}`, {
            draggable: room.canEdit() ? 'true' : null,
            oncontextmenu: e => { if (!room.canEdit()) return; e.preventDefault(); menu(main, actions(node)) },
            ondragstart: e => { drag = node.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', node.path) },
            ondragend: () => { drag = null },
            ondragover: e => { if (drag && canMove(readTree(doc), drag, folder ? node.id : node.parent)) { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.add('drop') } },
            ondragleave: e => e.currentTarget.classList.remove('drop'),
            ondrop: e => { e.preventDefault(); e.stopPropagation(); if (drag) move(drag, folder ? node.id : node.parent); drag = null; e.currentTarget.classList.remove('drop') },
          }, main, more))
        }
        if (folder && !shut) walk(node.id, depth + 1)
      }
    }
    walk('', 0)
    list.replaceChildren(...rows.length ? rows : [h('li.none', null, empty('Folder', 'No files', room.canEdit() ? 'Create a file to start.' : 'Nothing has been added yet.'))])
  }

  // Dropping on empty space moves to the project root.
  // Dropping on empty space moves to the project root; files dragged in from the computer are uploaded.
  const fromComputer = e => !drag && e.dataTransfer?.types.includes('Files')
  list.ondragover = e => { if ((drag && canMove(readTree(doc), drag, '')) || (fromComputer(e) && room.canEdit())) e.preventDefault() }
  list.ondrop = e => {
    e.preventDefault()
    if (fromComputer(e)) upload(e.dataTransfer.files, '')
    else if (drag) move(drag, '')
    drag = null
  }

  return { render, create }
}
