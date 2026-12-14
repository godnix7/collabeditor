// The room screen: connects the shared document and the room channel, and lays out the panels.
import { zipSync, strToU8 } from 'fflate'
import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { exportProject, filesMap, readTree } from '../../shared/tree.js'
import { api, avatar, button, h, icon, loading, logo, menu, modal, themeButton, toast } from '../ui.js'
import { createEditor, languageLabel } from './editor.js'
import { createFiles } from './files.js'
import { pointers, voiceChat } from './live.js'
import { chatPanel, commentsPanel, historyPanel, peoplePanel } from './panels.js'
import { createRun } from './run.js'

export async function openRoom ({ app, root, stale }, roomId) {
  const info = await api('GET', `rooms/${roomId}`)
  if (stale()) return
  document.title = `${info.name} - CodeRoom`

  const doc = new Y.Doc()
  // Edits are also kept in this browser, so work done offline survives a reload.
  const local = new IndexeddbPersistence(`coderoom:${app.user.id}:${roomId}`, doc)
  const wsBase = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`
  // disableBc: every change goes through the server, even between tabs of one browser.
  const provider = new WebsocketProvider(`${wsBase}/sync`, roomId, doc, { disableBc: true })

  const room = {
    id: roomId,
    name: info.name,
    role: info.role,
    locked: info.locked,
    user: app.user,
    doc,
    provider,
    awareness: provider.awareness,
    cid: null,
    members: [],
    peers: [],
    chat: [],
    comments: [],
    snapshots: [],
    ice: [],
    canEdit: () => room.role !== 'viewer',
    actions: {},
  }
  room.awareness.setLocalStateField('user', { id: app.user.id, name: app.user.name, color: app.user.color })

  // ---------- Room channel, with reconnect ----------
  let socket = null
  let retry = null
  let delay = 500
  let closed = false
  room.send = message => {
    if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify(message)); return true }
    if (message.t !== 'ptr' && message.t !== 'voice') toast('Not connected. Try again in a moment.', 'err')
    return false
  }

  const cleanup = () => {
    if (closed) return
    closed = true
    clearTimeout(retry)
    teardown.forEach(fn => fn())
    socket?.close()
    provider.destroy()
    local.destroy()
    doc.destroy()
  }
  const teardown = []

  root.replaceChildren(loading('Opening room'))
  // Wait for the local copy or the server, whichever has files first.
  await new Promise(resolve => {
    const ready = () => (provider.synced || filesMap(doc).size) && resolve()
    provider.on('sync', ready)
    local.once('synced', ready)
    setTimeout(resolve, 4000)
  })
  if (stale()) return cleanup()

  // ---------- Layout ----------
  const connection = h('span.conn', { role: 'status' })
  const cursor = h('span')
  const language = h('span')
  const typingNote = h('span.typing-note', { role: 'status' })
  const followNote = h('button.link.follow-note', { type: 'button', hidden: true, onclick: () => room.editor.follow(room.editor.following()) })
  const roleBadge = h('span.badge')
  const stack = h('div.avatars', { role: 'group', 'aria-label': 'People online' })

  const tabs = h('nav.tabs', { 'aria-label': 'Open files' })
  const editorHost = h('div.editor-host', { 'data-area': 'editor' })
  const tree = h('aside.explorer', { 'data-area': 'tree', 'aria-label': 'Explorer' })
  const terminal = h('section.terminal', { 'data-area': 'terminal', 'aria-label': 'Terminal' })
  const side = h('aside.side', { 'data-area': 'side', 'aria-label': 'Room panels' })

  const panels = [['people', 'Users', 'People'], ['chat', 'MessageSquare', 'Chat'], ['comments', 'MessageCircle', 'Comments'], ['history', 'History', 'History']]
  const hosts = Object.fromEntries(panels.map(([key, , label]) => [key, h(`div.side-panel`, { role: 'tabpanel', 'aria-label': label, hidden: key !== 'people' })]))
  const sideTabs = panels.map(([key, iconName, label]) => h('button.side-tab', { type: 'button', role: 'tab', 'data-panel': key, 'aria-selected': String(key === 'people'), onclick: () => showPanel(key) }, icon(iconName), h('span', null, label)))
  side.append(h('div.side-tabs', { role: 'tablist' }, sideTabs), ...Object.values(hosts))

  const toggle = (cls, on) => screen.classList.toggle(cls, on)
  const narrow = matchMedia('(max-width: 960px)')
  const panelButton = (label, iconName, drawer, desktopClass) => button(label, {
    icon: iconName,
    iconOnly: true,
    kind: 'ghost',
    onclick: () => {
      if (!narrow.matches) return toggle(desktopClass)
      const open = !screen.classList.contains(drawer)
      screen.classList.remove('show-tree', 'show-side')
      toggle(drawer, open)
    },
  })

  const editorBar = h('div.editor-bar', { 'data-area': 'tabs' }, tabs, h('div.row.tools', null,
    button('Find', { icon: 'Search', iconOnly: true, kind: 'ghost', title: 'Find (Ctrl+F)', onclick: () => room.editor.find() }),
    button('More editor actions', { icon: 'Ellipsis', iconOnly: true, kind: 'ghost', onclick: e => menu(e.currentTarget, [
      room.canEdit() && { label: 'Format document  (Shift+Alt+F)', icon: 'AlignLeft', run: () => room.editor.format() },
      room.canEdit() && { label: 'Find and replace  (Ctrl+H)', icon: 'Replace', run: () => room.editor.find(true) },
      room.canEdit() && { label: 'Undo my change  (Ctrl+Z)', icon: 'Undo2', run: () => room.editor.undo() },
      room.canEdit() && { label: 'Redo my change  (Ctrl+Y)', icon: 'Redo2', run: () => room.editor.redo() },
      { label: 'Go to file  (Ctrl+P)', icon: 'FileSearch', run: () => room.actions.quickOpen() },
      { label: 'Command palette  (F1)', icon: 'Command', run: () => room.editor.palette() },
      { label: 'Keyboard shortcuts', icon: 'Keyboard', run: shortcuts },
    ]) })))

  const screen = h('div.room', null,
    h('header.room-head', { 'data-area': 'header' },
      panelButton('Toggle explorer', 'PanelLeft', 'show-tree', 'hide-tree'),
      logo(),
      h('span.sep', { 'aria-hidden': 'true' }, '/'),
      h('h1', null, info.name),
      info.locked ? h('span.lock', { title: 'Locked' }, icon('Lock', 14)) : h('span.lock', { hidden: true }, icon('Lock', 14)),
      h('div.spacer'),
      stack,
      button('Invite', { icon: 'UserPlus', class: 'invite-btn writes', onclick: () => room.actions.invite('editor') }),
      themeButton(t => api('PATCH', 'me', { settings: { theme: t } }).catch(() => {})),
      panelButton('Toggle side panel', 'PanelRight', 'show-side', 'hide-side')),
    tree,
    h('main.center', null, editorBar, editorHost, terminal),
    side,
    h('footer.status', { 'data-area': 'status' }, connection, roleBadge, typingNote, followNote, h('div.spacer'), language, cursor))

  root.replaceChildren(screen)

  function showPanel (key) {
    for (const [name, el] of Object.entries(hosts)) el.hidden = name !== key
    for (const tab of sideTabs) {
      tab.setAttribute('aria-selected', String(tab.dataset.panel === key))
      if (tab.dataset.panel === key) tab.classList.remove('unread')
    }
  }
  const notify = key => { if (hosts[key].hidden || (narrow.matches && !screen.classList.contains('show-side'))) side.querySelector(`[data-panel="${key}"]`).classList.add('unread') }

  function status () {
    const editor = room.editor
    const file = editor && readTree(doc).get(editor.active())
    const position = editor?.editor.getPosition()
    cursor.textContent = file && position ? `Ln ${position.lineNumber}, Col ${position.column}` : ''
    language.textContent = file ? languageLabel(file.name) : ''
    roleBadge.textContent = room.role
    const followed = editor && editor.following() !== null && room.awareness.getStates().get(editor.following())
    followNote.hidden = !followed
    followNote.textContent = followed ? `Following ${followed.user?.name} (click to stop)` : ''
  }

  // ---------- Parts ----------
  const files = createFiles(room, tree)
  room.voice = voiceChat(room, () => people.render())
  const people = peoplePanel(room, hosts.people)
  const chat = chatPanel(room, hosts.chat)
  const comments = commentsPanel(room, hosts.comments)
  const history = historyPanel(room, hosts.history)
  const run = createRun(room, terminal)

  let typingTimer = null
  Object.assign(room.actions, {
    toast,
    run: () => run.run(),
    save: label => room.canEdit() && room.send({ t: 'save', label }) && toast('Version saved.'),
    comment: line => { showPanel('comments'); if (narrow.matches) { screen.classList.remove('show-tree'); toggle('show-side', true) } else toggle('hide-side', false); comments.start(line) },
    closeDrawers: () => screen.classList.remove('show-tree', 'show-side'),
    showTerminal: () => { toggle('hide-terminal', false); room.actions.closeDrawers() },
    typing () {
      if (!typingTimer) room.awareness.setLocalStateField('typing', true)
      clearTimeout(typingTimer)
      typingTimer = setTimeout(() => { typingTimer = null; room.awareness.setLocalStateField('typing', false) }, 1500)
    },
    async invite (role) {
      let link
      try {
        link = `${location.origin}/invite/${(await api('POST', `rooms/${roomId}/invite`, { role })).code}`
        await navigator.clipboard.writeText(link)
        toast(`${role === 'viewer' ? 'Viewer' : 'Editor'} invite link copied.`)
      } catch (error) {
        if (!link) return toast(error.message, 'err')
        const input = h('input', { value: link, readonly: true, 'aria-label': 'Invite link' })
        modal('Invite link', [h('p.muted', null, 'Copy this link and send it.'), input])
        input.select()
      }
    },
    download () {
      const entries = Object.fromEntries(exportProject(doc).map(f => f.type === 'folder' ? [`${f.path}/`, new Uint8Array()] : [f.path, strToU8(f.content)]))
      const url = URL.createObjectURL(new Blob([zipSync(entries)], { type: 'application/zip' }))
      h('a', { href: url, download: `${room.name.replace(/[^\w .-]/g, '_')}.zip` }).click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    quickOpen () {
      const all = [...readTree(doc).values()].filter(n => n.type === 'file').sort((a, b) => a.path.localeCompare(b.path))
      const input = h('input', { placeholder: 'Type a file name', 'aria-label': 'Go to file' })
      const list = h('ul.quick')
      let close
      const matches = () => all.filter(n => n.path.toLowerCase().includes(input.value.toLowerCase())).slice(0, 12)
      const pick = node => { close(); room.editor.show(node.id); room.editor.editor.focus() }
      const draw = () => list.replaceChildren(...matches().map(n => h('li', null, h('button', { type: 'button', onclick: () => pick(n) }, icon('File', 14), h('span', null, n.path)))))
      input.oninput = draw
      input.onkeydown = e => { if (e.key === 'Enter' && matches()[0]) { e.preventDefault(); pick(matches()[0]) } }
      close = modal('Go to file', [input, list])
      draw()
      input.focus()
    },
  })

  function shortcuts () {
    const keys = [['Ctrl+Enter', 'Run the open file'], ['Ctrl+S', 'Save a version'], ['Ctrl+P', 'Go to file'], ['Ctrl+F / Ctrl+H', 'Find / replace'], ['Shift+Alt+F', 'Format document'], ['Ctrl+D', 'Select next occurrence'], ['Alt+Click', 'Add another cursor'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo your own edits'], ['Ctrl+Alt+M', 'Comment on this line'], ['F1', 'Command palette'], ['F2 / Delete', 'Rename / delete in the explorer']]
    modal('Keyboard shortcuts', h('dl.keys', null, keys.map(([k, what]) => [h('dt', null, h('kbd', null, k)), h('dd', null, what)])))
  }

  // Ctrl+S anywhere in the room saves a version instead of the browser's "save page".
  const saveKey = e => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's' || e.defaultPrevented) return
    e.preventDefault()
    if (!editorHost.contains(e.target)) room.actions.save()
  }
  addEventListener('keydown', saveKey)
  teardown.push(() => removeEventListener('keydown', saveKey))

  const points = pointers(room, screen)
  teardown.push(() => points.destroy(), () => room.voice.destroy(), () => run.destroy(), () => room.editor?.destroy())

  room.editor = createEditor(room, { tabs, host: editorHost, onStatus: status, onFile: () => { files.render(); people.render(); points.redraw() } })
  room.editor.editor.onDidScrollChange(() => points.redraw())
  // Line numbers in the comments panel move with edits above them.
  let commentTimer = null
  room.editor.editor.onDidChangeModelContent(() => {
    if (!room.comments.length) return
    clearTimeout(commentTimer)
    commentTimer = setTimeout(() => comments.render(), 300)
  })
  teardown.push(() => clearTimeout(commentTimer))

  const applyRole = () => {
    screen.classList.toggle('viewer', !room.canEdit())
    room.editor.applyRole()
    files.render(); people.render(); history.render(); status()
  }

  let treeQueued = false
  const onTree = () => {
    if (treeQueued) return
    treeQueued = true
    queueMicrotask(() => { treeQueued = false; if (closed) return; room.editor.syncTree(); files.render(); people.render(); comments.render() })
  }
  filesMap(doc).observeDeep(onTree)

  // ---------- Presence: avatars, typing, who is where ----------
  let presence = ''
  const onPresence = () => {
    const others = [...room.awareness.getStates()].filter(([id, s]) => s.user && id !== doc.clientID)
    const typing = others.filter(([, s]) => s.typing).map(([, s]) => s.user.name)
    typingNote.textContent = typing.length ? `${typing.join(', ')} ${typing.length > 1 ? 'are' : 'is'} typing` : ''
    // Cursor moves arrive constantly; only redraw the lists when something they show has changed.
    const next = JSON.stringify(others.map(([id, s]) => [id, s.user.name, s.user.color, s.file]))
    if (next === presence) return
    presence = next
    stack.replaceChildren(...others.map(([id, s]) => {
      const el = h('button.avatar-btn', { type: 'button', 'aria-label': `Follow ${s.user.name}`, title: `${s.user.name}${readTree(doc).get(s.file) ? ` in ${readTree(doc).get(s.file).path}` : ''}. Click to follow.`, onclick: () => room.editor.follow(id) }, avatar(s.user))
      return el
    }), avatar(app.user, '.me'))
    files.render()
    people.render()
  }
  room.awareness.on('change', onPresence)

  const handlers = {
    hello (m) {
      Object.assign(room, { cid: m.cid, role: m.role, locked: m.locked, members: m.members, chat: m.chat, comments: m.comments, snapshots: m.snapshots, ice: m.ice, peers: m.peers })
      chat.render(); comments.render(); history.render(); applyRole()
      run.setRunning(m.running)
      run.reset(m.backlog)
      room.editor.refreshDecorations()
    },
    runner: m => run.setRunner(m.runner),
    members (m) { room.members = m.members; people.render() },
    peers (m) { room.peers = m.peers; points.keep(m.peers); room.voice.keep(m.peers); people.render() },
    role (m) { room.role = m.role; applyRole(); toast(`You are now ${m.role === 'viewer' ? 'a viewer' : 'an editor'}.`); if (room.canEdit()) provider.disconnect(), provider.connect() },
    lock (m) { room.locked = m.locked; screen.querySelector('.room-head .lock').hidden = !m.locked; people.render() },
    ptr: m => points.receive(m),
    chat (m) { chat.add(m.message); notify('chat') },
    typing (m) {
      chat.typing.textContent = `${m.name} is typing`
      clearTimeout(chat.typing.timer)
      chat.typing.timer = setTimeout(() => { chat.typing.textContent = '' }, 2500)
    },
    comments (m) { const more = m.comments.length > room.comments.length; room.comments = m.comments; comments.render(); room.editor.refreshDecorations(); if (more) notify('comments') },
    snapshots (m) { room.snapshots = m.snapshots; history.render() },
    view: m => history.compare(m.label, m.files),
    run: m => run.setRunning(m.running),
    output: m => run.output(m),
    signal: m => room.voice.signal(m),
    error: m => toast(m.text, 'err'),
    notice: m => toast(m.text),
    kicked () {
      cleanup()
      toast('You no longer have access to that room.', 'err')
      app.go('/dashboard')
    },
  }

  const setConnection = () => {
    const online = provider.wsconnected && socket?.readyState === WebSocket.OPEN
    connection.className = `conn ${online ? 'ok' : 'off'}`
    connection.replaceChildren(icon(online ? 'Wifi' : 'WifiOff', 14), h('span', null, online ? 'Connected' : 'Offline. Edits are kept and will sync'))
  }
  provider.on('status', setConnection)

  function connect () {
    socket = new WebSocket(`${wsBase}/room/${roomId}`)
    socket.onopen = () => { delay = 500; setConnection() }
    socket.onmessage = event => {
      const message = JSON.parse(event.data)
      if (!closed && Object.hasOwn(handlers, message.t)) handlers[message.t](message)
    }
    socket.onclose = async event => {
      if (closed) return
      setConnection()
      points.keep([])
      room.voice.reset()
      if (event.code === 4001) return handlers.kicked()
      // A refused socket looks like a network error, so ask whether we still have access.
      try { await api('GET', `rooms/${roomId}`) } catch (error) {
        if (error.status === 404) return handlers.kicked()
        if (error.status === 401) { cleanup(); app.user = null; return app.go('/login') }
      }
      if (closed) return
      retry = setTimeout(connect, delay)
      delay = Math.min(delay * 2, 8000)
    }
  }

  onPresence()
  files.render()
  people.render()
  setConnection()
  status()
  connect()
  // Lets the end-to-end test read the shared document without screen scraping.
  if (location.hostname === 'localhost') window.__coderoom = room
  return cleanup
}
