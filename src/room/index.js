// The room screen. Connects the shared document (Yjs) and the room channel, lays out the workbench
// (activity bar, side views, split editors, bottom panel, room panels) and registers every command.
import { strToU8, zipSync } from 'fflate'
import { IndexeddbPersistence } from 'y-indexeddb'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { exportProject, filesMap, readTree } from '../../shared/tree.js'
import { api, avatar, button, h, icon, loading, logo, menu, modal, setTheme, theme, themeButton, toast } from '../ui.js'
import { aiPanel } from './ai.js'
import { createCommands } from './commands.js'
import { debugView } from './debug.js'
import { createEditor, languageLabel } from './editor.js'
import { createExtensions } from './extensions.js'
import { createFiles } from './files.js'
import { pointers, voiceChat } from './live.js'
import { chatPanel, commentsPanel, historyPanel, peoplePanel } from './panels.js'
import { problemsPanel } from './problems.js'
import { createRun } from './run.js'
import { scmView } from './scm.js'
import { searchView } from './search.js'
import { openSettings } from './settings.js'

export async function openRoom ({ app, root, stale }, roomId) {
  const info = await api('GET', `rooms/${roomId}`)
  if (stale()) return
  document.title = `${info.name} - CodeRoom`

  const doc = new Y.Doc()
  // Edits are also kept in this browser, so work done offline is not lost if the tab closes.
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
    tree: () => readTree(doc),
    actions: {},
  }
  room.awareness.setLocalStateField('user', { id: app.user.id, name: app.user.name, color: app.user.color })

  // ---------- Room channel, with reconnect and request/reply ----------
  let socket = null
  let retry = null
  let delay = 500
  let closed = false
  let rids = 0
  const waiting = new Map() // rid -> {resolve, reject}
  room.send = (message, { quiet } = {}) => {
    if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify(message)); return true }
    if (!quiet && !['ptr', 'voice', 'lint'].includes(message.t)) toast('Not connected. Try again in a moment.', 'err')
    return false
  }
  room.request = (message, opts) => new Promise((resolve, reject) => {
    const rid = `${++rids}`
    if (!room.send({ ...message, rid }, opts)) return reject(new Error('Not connected.'))
    waiting.set(rid, { resolve, reject })
  })

  const teardown = []
  const cleanup = () => {
    if (closed) return
    closed = true
    clearTimeout(retry)
    teardown.reverse().forEach(fn => { try { fn() } catch (error) { console.error(error) } })
    socket?.close()
    provider.destroy()
    local.destroy()
    doc.destroy()
  }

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
  const narrow = matchMedia('(max-width: 960px)')
  const connection = h('span.conn', { role: 'status' })
  const branchItem = h('button.status-item', { type: 'button', hidden: true, title: 'Source control', onclick: () => showView('scm') })
  const problemItem = h('button.status-item', { type: 'button', title: 'Problems', onclick: () => showBottom('problems') })
  const debugItem = h('span.status-item.debugging', { hidden: true })
  const cursor = h('span')
  const language = h('span')
  const typingNote = h('span.typing-note', { role: 'status' })
  const followNote = h('button.link.follow-note', { type: 'button', hidden: true, onclick: () => room.editor.stopFollow() })
  const roleBadge = h('span.badge')
  const extensionItems = h('span.ext-items')
  const stack = h('div.avatars', { role: 'group', 'aria-label': 'People online' })

  // Left: activity bar and its views.
  const views = [['explorer', 'Files', 'Explorer'], ['search', 'Search', 'Search'], ['scm', 'GitBranch', 'Source control'], ['debug', 'Bug', 'Run and debug'], ['extensions', 'Puzzle', 'Extensions']]
  const viewHosts = Object.fromEntries(views.map(([key, , label]) => [key, h('div.view', { 'aria-label': label, hidden: key !== 'explorer' })]))
  const activityButtons = views.map(([key, name, label]) => h('button.activity-btn', { type: 'button', 'data-view': key, 'aria-label': label, title: label, 'aria-pressed': String(key === 'explorer'), onclick: () => showView(key, true) }, icon(name, 20)))
  const activity = h('nav.activity', { 'data-area': 'activity', 'aria-label': 'Views' }, activityButtons,
    h('div.spacer'),
    h('button.activity-btn', { type: 'button', 'aria-label': 'Settings', title: 'Settings (Ctrl+,)', onclick: () => openSettings(room) }, icon('Settings', 20)))
  const left = h('aside.left', { 'data-area': 'tree', 'aria-label': 'Side views' }, Object.values(viewHosts))

  // Center: editors and the bottom panel.
  const editorArea = h('div.editor-area')
  const bottomTabs = [['terminal', 'Terminal'], ['problems', 'Problems']]
  const problemCount = h('span.count', { hidden: true })
  const bottomHosts = Object.fromEntries(bottomTabs.map(([key, label]) => [key, h('div.bottom-body', { role: 'tabpanel', 'aria-label': label, hidden: key !== 'terminal' })]))
  const terminalTools = h('div.row.bottom-tools')
  const bottomTabButtons = bottomTabs.map(([key, label]) => h('button.bottom-tab', { type: 'button', role: 'tab', 'data-tab': key, 'aria-selected': String(key === 'terminal'), onclick: () => showBottom(key) }, label, key === 'problems' ? problemCount : null))
  const bottom = h('section.bottom', { 'data-area': 'terminal', 'aria-label': 'Panel' },
    h('div.bottom-head', null, h('div.row', { role: 'tablist', 'aria-label': 'Panel' }, bottomTabButtons), h('div.spacer'), terminalTools,
      button('Toggle panel', { icon: 'PanelBottom', iconOnly: true, kind: 'ghost', onclick: () => screen.classList.toggle('hide-terminal') })),
    Object.values(bottomHosts))

  // Right: room panels. Extensions can add more.
  const sidePanels = [['people', 'Users', 'People'], ['chat', 'MessageSquare', 'Chat'], ['comments', 'MessageCircle', 'Comments'], ['history', 'History', 'History'], ['ai', 'Bot', 'AI']]
  const sideHosts = {}
  const sideTabList = h('div.side-tabs', { role: 'tablist', 'aria-label': 'Room panels' })
  const side = h('aside.side', { 'data-area': 'side', 'aria-label': 'Room panels' }, sideTabList)
  let current = null
  function addSidePanel (key, iconName, label) {
    const host = h('div.side-panel', { role: 'tabpanel', 'aria-label': label, hidden: true })
    const tab = h('button.side-tab', { type: 'button', role: 'tab', title: label, 'data-panel': key, 'aria-selected': 'false', onclick: () => showPanel(key) }, icon(iconName), h('span', null, label))
    sideHosts[key] = host
    sideTabList.append(tab)
    side.append(host)
    host.remove = () => { tab.remove(); host.parentNode?.removeChild(host); delete sideHosts[key]; if (host === current) showPanel('people') }
    return host
  }
  for (const [key, name, label] of sidePanels) addSidePanel(key, name, label)

  const palette = h('button.command-center', { type: 'button', onclick: () => room.commands.palette('>'), title: 'Search files and commands', 'aria-label': 'Command palette' }, icon('Search', 14), h('span', null, `Search ${info.name}`), h('kbd', null, 'Ctrl+Shift+P'))
  const screen = h('div.room', null,
    h('header.room-head', { 'data-area': 'header' },
      button('Toggle side bar', { icon: 'PanelLeft', iconOnly: true, kind: 'ghost', onclick: () => toggleLeft() }),
      logo(),
      h('span.sep', { 'aria-hidden': 'true' }, '/'),
      h('h1', null, info.name),
      h('span.lock', { title: 'Locked', hidden: !info.locked }, icon('Lock', 14)),
      h('div.spacer'), palette, h('div.spacer'),
      stack,
      button('Invite', { icon: 'UserPlus', class: 'invite-btn writes', onclick: () => room.actions.invite('editor') }),
      themeButton(t => api('PATCH', 'me', { settings: { theme: t } }).catch(() => {})),
      button('Toggle room panel', { icon: 'PanelRight', iconOnly: true, kind: 'ghost', onclick: () => toggleRight() })),
    activity, left,
    h('main.center', null, editorArea, bottom),
    side,
    h('footer.status', { 'data-area': 'status' }, connection, branchItem, problemItem, debugItem, roleBadge, typingNote, followNote, h('div.spacer'), extensionItems, language, cursor))
  root.replaceChildren(screen)

  const toggleLeft = () => {
    if (!narrow.matches) return screen.classList.toggle('hide-left')
    screen.classList.remove('show-side')
    screen.classList.toggle('show-left')
  }
  const toggleRight = () => {
    if (!narrow.matches) return screen.classList.toggle('hide-side')
    screen.classList.remove('show-left')
    screen.classList.toggle('show-side')
  }
  const closeDrawers = () => screen.classList.remove('show-left', 'show-side')

  function showView (key, fromButton) {
    const open = !viewHosts[key].hidden && (narrow.matches ? screen.classList.contains('show-left') : !screen.classList.contains('hide-left'))
    if (fromButton && open) return toggleLeft() // clicking the open view's button hides the side bar
    for (const [name, el] of Object.entries(viewHosts)) el.hidden = name !== key
    for (const b of activityButtons) b.setAttribute('aria-pressed', String(b.dataset.view === key))
    screen.classList.remove('hide-left')
    if (narrow.matches) { screen.classList.remove('show-side'); screen.classList.add('show-left') }
    viewParts[key]?.refresh?.()
  }
  function showPanel (key, reveal = true) {
    if (!sideHosts[key]) return
    for (const [name, el] of Object.entries(sideHosts)) el.hidden = name !== key
    for (const tab of sideTabList.children) {
      tab.setAttribute('aria-selected', String(tab.dataset.panel === key))
      if (tab.dataset.panel === key) tab.classList.remove('unread')
    }
    current = sideHosts[key]
    if (reveal) {
      screen.classList.remove('hide-side')
      if (narrow.matches) { screen.classList.remove('show-left'); screen.classList.add('show-side') }
    }
    current.onshow?.()
  }
  function showBottom (key) {
    for (const [name, el] of Object.entries(bottomHosts)) el.hidden = name !== key
    for (const b of bottomTabButtons) b.setAttribute('aria-selected', String(b.dataset.tab === key))
    terminalTools.hidden = key !== 'terminal'
    screen.classList.remove('hide-terminal')
    closeDrawers()
  }
  const notify = key => { if (sideHosts[key]?.hidden || (narrow.matches && !screen.classList.contains('show-side'))) sideTabList.querySelector(`[data-panel="${key}"]`)?.classList.add('unread') }

  function status () {
    const editor = room.editor
    const file = editor && room.tree().get(editor.active())
    const position = editor?.editor.getPosition()
    cursor.textContent = file && position ? `Ln ${position.lineNumber}, Col ${position.column}` : ''
    language.textContent = file ? languageLabel(file.name) : ''
    roleBadge.textContent = room.role
    const followed = editor && editor.following() !== null && room.awareness.getStates().get(editor.following())
    followNote.hidden = !followed
    followNote.textContent = followed ? `Following ${followed.user?.name} (click to stop)` : ''
  }

  // ---------- Parts ----------
  let problems = null
  room.commands = createCommands(room)
  // The editor reports changes from its first moment; the parts it informs are created just below.
  room.editor = createEditor(room, { host: editorArea, onStatus: status, onFile: () => queueMicrotask(fileChanged), onScroll: () => queueMicrotask(() => points.redraw()) })
  const files = createFiles(room, viewHosts.explorer)
  room.voice = voiceChat(room, () => people.render())
  const people = peoplePanel(room, sideHosts.people)
  const chat = chatPanel(room, sideHosts.chat)
  const comments = commentsPanel(room, sideHosts.comments)
  const history = historyPanel(room, sideHosts.history)
  const run = createRun(room, bottomHosts.terminal, terminalTools)
  const search = searchView(room, viewHosts.search)
  const scm = scmView(room, viewHosts.scm)
  const debug = debugView(room, viewHosts.debug)
  room.ai = aiPanel(room, sideHosts.ai)
  problems = problemsPanel(room, bottomHosts.problems, (errors, warnings) => {
    problemCount.hidden = !(errors + warnings)
    problemCount.textContent = String(errors + warnings)
    problemItem.replaceChildren(icon('CircleX', 14), h('span', null, String(errors)), icon('TriangleAlert', 14), h('span', null, String(warnings)))
    problemItem.setAttribute('aria-label', `${errors} errors, ${warnings} warnings. Show problems.`)
  })
  function fileChanged () {
    if (closed) return
    files.render(); people.render(); points.redraw(); problems.opened(room.editor.active())
  }
  room.problemsFor = id => problems.forFile(id).map(p => ({ line: p.line, message: p.message }))
  const points = pointers(room, screen)
  const docListeners = new Set()
  const extensions = createExtensions(room, {
    statusItem: () => { const el = h('span.status-item'); extensionItems.append(el); return el },
    sidePanel: (key, iconName, label) => addSidePanel(key, iconName, label),
    onDocChange: fn => { docListeners.add(fn); return () => docListeners.delete(fn) },
  })
  const viewParts = { search, scm, debug, extensions: extensions.view(viewHosts.extensions) }
  teardown.push(() => points.destroy(), () => room.voice.destroy(), () => run.destroy(), () => room.editor.destroy(), () => room.ai.destroy(), () => problems.destroy(), () => room.commands.destroy(), () => extensions.destroy())
  showPanel('people', false)

  // Comments show as marks beside line numbers; they follow their line as text changes.
  room.editor.decorate('comments', fileId => {
    const lines = new Map()
    for (const c of room.comments) {
      if (c.fileId !== fileId || c.resolved || c.parent) continue
      const line = room.editor.lineOf(c.fileId, c.anchor, c.line)
      lines.set(line, [...lines.get(line) ?? [], `${c.name}: ${c.text}`])
    }
    return [...lines].map(([line, texts]) => ({
      range: new room.editor.monaco.Range(line, 1, line, 1),
      options: { isWholeLine: true, className: 'comment-line', linesDecorationsClassName: 'comment-mark', hoverMessage: texts.map(value => ({ value: value.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, '\\$&') })) },
    }))
  })

  let typingTimer = null
  Object.assign(room.actions, {
    toast,
    showPanel,
    showView,
    showTerminal: () => showBottom('terminal'),
    closeDrawers,
    settings: section => openSettings(room, section),
    run: () => run.run(),
    save: label => room.canEdit() && room.send({ t: 'save', label }) && toast('Version saved.'),
    gutter: (fileId, line) => debug.toggle(fileId, line),
    comment: line => { showPanel('comments'); comments.start(line) },
    showComments: () => showPanel('comments'),
    typing () {
      if (!typingTimer) room.awareness.setLocalStateField('typing', true)
      clearTimeout(typingTimer)
      typingTimer = setTimeout(() => { typingTimer = null; room.awareness.setLocalStateField('typing', false) }, 1500)
    },
    editorMenu: anchor => menu(anchor, [
      room.canEdit() && { label: 'Format document', icon: 'AlignLeft', run: () => room.editor.format() },
      { label: 'Find', icon: 'Search', run: () => room.editor.find() },
      room.canEdit() && { label: 'Find and replace', icon: 'Replace', run: () => room.editor.find(true) },
      room.canEdit() && { label: 'Undo my change', icon: 'Undo2', run: () => room.editor.undo() },
      { label: 'Split editor', icon: 'Columns2', run: () => room.editor.split() },
      { label: 'AI: Explain this code', icon: 'Bot', run: () => room.ai.explain() },
      room.canEdit() && { label: 'AI: Fix this file', icon: 'Wand2', run: () => room.ai.fix() },
      { label: 'Command palette', icon: 'Command', run: () => room.commands.palette('>') },
      { label: 'Keyboard shortcuts', icon: 'Keyboard', run: () => room.commands.keybindings() },
    ]),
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
  })

  // ---------- Commands ----------
  const c = room.commands.register
  c('workbench.palette', 'Show all commands', () => room.commands.palette('>'), { key: 'Ctrl+Shift+P', category: 'View' })
  c('workbench.commands', 'Command palette', () => room.commands.palette('>'), { key: 'F1', category: 'View' })
  c('workbench.quickOpen', 'Go to file', () => room.commands.palette(''), { key: 'Ctrl+P', category: 'Go' })
  c('workbench.settings', 'Open settings', () => openSettings(room), { key: 'Ctrl+,', category: 'Preferences' })
  c('workbench.keybindings', 'Keyboard shortcuts', () => room.commands.keybindings(), { key: 'Ctrl+Alt+K', category: 'Preferences' })
  c('workbench.theme', 'Switch between dark and light theme', () => { setTheme(theme() === 'dark' ? 'light' : 'dark'); api('PATCH', 'me', { settings: { theme: theme() } }).catch(() => {}) }, { category: 'Preferences' })
  for (const [key, , label] of views) c(`view.${key}`, `Show ${label.toLowerCase()}`, () => showView(key), { key: { explorer: 'Ctrl+Shift+E', search: 'Ctrl+Shift+F', scm: 'Ctrl+Shift+G', debug: 'Ctrl+Shift+D', extensions: 'Ctrl+Shift+X' }[key], category: 'View' })
  for (const [key, , label] of sidePanels) c(`panel.${key}`, `Show ${label === 'AI' ? 'AI assistant' : label.toLowerCase()}`, () => { showPanel(key); if (key === 'ai') sideHosts.ai.querySelector('textarea')?.focus() }, { key: key === 'ai' ? 'Ctrl+Alt+I' : '', category: 'View' })
  c('view.terminal', 'Show terminal', () => showBottom('terminal'), { key: 'Ctrl+`', category: 'View' })
  c('view.problems', 'Show problems', () => showBottom('problems'), { key: 'Ctrl+Shift+M', category: 'View' })
  c('view.toggleSidebar', 'Toggle side bar', toggleLeft, { key: 'Ctrl+B', category: 'View' })
  c('run.start', 'Run the open file', () => run.run(), { key: 'Ctrl+Enter', category: 'Run', when: 'can-edit' })
  c('run.stop', 'Stop the program', () => room.send({ t: 'stop' }), { category: 'Run', when: 'can-edit' })
  c('debug.start', 'Start or continue debugging', () => debug.start(), { key: 'F5', category: 'Debug', when: 'can-edit' })
  c('debug.stop', 'Stop debugging', () => debug.isDebugging() && debug.send('q'), { key: 'Shift+F5', category: 'Debug', when: 'can-edit' })
  c('debug.stepOver', 'Step over', () => debug.isPaused() && debug.send('n'), { key: 'F10', category: 'Debug', when: 'can-edit' })
  c('debug.stepInto', 'Step into', () => debug.isPaused() && debug.send('s'), { key: 'F11', category: 'Debug', when: 'can-edit' })
  c('debug.stepOut', 'Step out', () => debug.isPaused() && debug.send('o'), { key: 'Shift+F11', category: 'Debug', when: 'can-edit' })
  c('debug.toggleBreakpoint', 'Toggle breakpoint', () => debug.toggle(room.editor.active(), room.editor.editor.getPosition()?.lineNumber), { key: 'F9', category: 'Debug', when: 'editor' })
  c('history.save', 'Save a version', () => room.actions.save(), { key: 'Ctrl+S', category: 'History' })
  c('editor.split', 'Split editor', () => room.editor.split(), { key: 'Ctrl+\\', category: 'Editor' })
  c('editor.closeTab', 'Close the open file', () => room.editor.close(), { key: 'Alt+W', category: 'Editor' })
  c('editor.undo', 'Undo my change', () => room.editor.undo(), { key: 'Ctrl+Z', category: 'Editor', when: 'editor' })
  c('editor.redo', 'Redo my change', () => room.editor.redo(), { key: 'Ctrl+Y', category: 'Editor', when: 'editor' })
  c('editor.redoAlt', 'Redo my change (alternative)', () => room.editor.redo(), { key: 'Ctrl+Shift+Z', category: 'Editor', when: 'editor' })
  c('editor.formatDocument', 'Format document', () => room.editor.format(), { category: 'Editor', when: 'can-edit' })
  c('comment.add', 'Comment on this line', () => room.actions.comment(room.editor.editor.getPosition()?.lineNumber ?? 1), { key: 'Ctrl+Alt+M', category: 'Comments', when: 'editor' })
  c('ai.explain', 'Explain this code', () => room.ai.explain(), { key: 'Ctrl+Alt+E', category: 'AI' })
  c('ai.fix', 'Fix this file', () => room.ai.fix(), { key: 'Ctrl+Alt+F', category: 'AI', when: 'can-edit' })
  c('files.newFile', 'New file', () => { showView('explorer'); files.create('', 'file') }, { key: 'Alt+N', category: 'Files', when: 'can-edit' })
  c('files.newFolder', 'New folder', () => { showView('explorer'); files.create('', 'folder') }, { category: 'Files', when: 'can-edit' })
  c('files.download', 'Download the project as a zip', () => room.actions.download(), { category: 'Files' })
  c('search.find', 'Search in all files', () => { showView('search'); search.focus(room.editor.selection()) }, { category: 'Search' })
  c('git.open', 'Open source control', () => showView('scm'), { category: 'Git' })
  c('room.invite', 'Copy editor invite link', () => room.actions.invite('editor'), { category: 'Room' })
  c('room.inviteViewer', 'Copy viewer invite link', () => room.actions.invite('viewer'), { category: 'Room' })
  c('follow.stop', 'Stop following', () => room.editor.stopFollow(), { category: 'Room' })

  const applyRole = () => {
    screen.classList.toggle('viewer', !room.canEdit())
    room.editor.applyRole()
    files.render(); people.render(); history.render(); status(); debug.refresh()
  }

  // ---------- The shared document ----------
  let treeQueued = false
  const onTree = () => {
    if (treeQueued) return
    treeQueued = true
    queueMicrotask(() => { treeQueued = false; if (closed) return; room.editor.syncTree(); files.render(); people.render(); comments.render(); debug.refresh() })
  }
  filesMap(doc).observeDeep(onTree)
  let commentTimer = null
  const onUpdate = (_update, origin) => {
    docListeners.forEach(fn => fn())
    search.refresh()
    if (!viewHosts.scm.hidden) scm.changed()
    room.editor.refreshDecorations()
    if (room.comments.length) { clearTimeout(commentTimer); commentTimer = setTimeout(() => comments.render(), 300) }
    // Re-check the file this person just changed (their own edits, not ones arriving from others).
    if (origin && origin !== provider && origin !== local && room.editor.active()) problems.edited(room.editor.active())
  }
  doc.on('update', onUpdate)
  teardown.push(() => doc.off('update', onUpdate), () => clearTimeout(commentTimer))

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
    const tree = room.tree()
    stack.replaceChildren(...others.map(([id, s]) => h('button.avatar-btn', { type: 'button', 'aria-label': `Follow ${s.user.name}`, title: `${s.user.name}${tree.get(s.file) ? ` in ${tree.get(s.file).path}` : ''}. Click to follow.`, onclick: () => room.editor.follow(id) }, avatar(s.user))), avatar(app.user, '.me'))
    files.render()
    people.render()
  }
  room.awareness.on('change', onPresence)

  // ---------- Messages from the room channel ----------
  const refreshBranch = async () => {
    try {
      const s = await room.request({ t: 'git', op: 'status' }, { quiet: true })
      branchItem.hidden = !s.ready
      if (s.ready) branchItem.replaceChildren(icon('GitBranch', 14), h('span', null, s.branch + (s.changes.length ? '*' : '')))
    } catch {}
  }
  const handlers = {
    hello (m) {
      Object.assign(room, { cid: m.cid, role: m.role, locked: m.locked, members: m.members, chat: m.chat, comments: m.comments, snapshots: m.snapshots, ice: m.ice, peers: m.peers })
      chat.render(); comments.render(); history.render(); applyRole()
      run.setRunning(m.running)
      run.reset(m.backlog)
      debug.setRunning(m.running)
      if (m.debug) debug.setState(m.debug)
      problems.load(m.problems)
      room.editor.refreshDecorations()
      refreshBranch()
    },
    reply (m) {
      const w = waiting.get(m.rid)
      if (!w) return
      waiting.delete(m.rid)
      if (m.error) w.reject(new Error(m.error))
      else w.resolve(m.data)
    },
    runner: m => run.setRunner(m.runner),
    members (m) { room.members = m.members; people.render() },
    peers (m) { room.peers = m.peers; points.keep(m.peers); room.voice.keep(m.peers); people.render() },
    role (m) { room.role = m.role; applyRole(); toast(`You are now ${m.role === 'viewer' ? 'a viewer' : 'an editor'}.`); if (room.canEdit()) { provider.disconnect(); provider.connect() } },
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
    run (m) {
      run.setRunning(m.running)
      debug.setRunning(m.running)
      debugItem.hidden = !m.running?.debug
      debugItem.replaceChildren(icon('Bug', 14), h('span', null, 'Debugging'))
    },
    debug (m) {
      debug.setState(m.state)
      debugItem.replaceChildren(icon('Bug', 14), h('span', null, m.state.event === 'paused' ? `Paused at ${m.state.stack[0]?.file}:${m.state.stack[0]?.line}` : 'Debugging'))
    },
    problems: m => problems.set(m.fileId, m.items),
    git (m) { scm.changed(); refreshBranch(); if (m.op === 'checkout' || m.op === 'branch') toast(`${m.by} switched the project to another branch.`) },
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
      for (const w of waiting.values()) w.reject(new Error('The connection dropped. Try again.'))
      waiting.clear()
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

  if (narrow.matches) screen.classList.add('hide-terminal')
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
