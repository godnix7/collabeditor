// Right-hand panels: people, chat, comments, history.
import { exportProject, readTree } from '../../shared/tree.js'
import { ago, ask, avatar, button, empty, h, icon, modal } from '../ui.js'

const time = ms => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

// ---------- People ----------
export function peoplePanel (room, host) {
  const list = h('ul.people')
  const voiceBtn = button('Join voice', { icon: 'Mic', onclick: () => room.voice.toggle() })
  const muteBtn = button('Mute', { icon: 'MicOff', onclick: () => room.voice.mute(), hidden: true })
  const invite = h('div.invite', null,
    h('h3', null, 'Invite'),
    h('div.row.wrap', null,
      button('Copy editor link', { icon: 'Link', onclick: () => room.actions.invite('editor') }),
      button('Copy viewer link', { icon: 'Eye', onclick: () => room.actions.invite('viewer') })))
  const lock = h('input', { type: 'checkbox', onchange: e => room.send({ t: 'lock', locked: e.target.checked }) })
  const lockRow = h('label.check', null, lock, h('span', null, 'Lock room (no new people can join)'))
  host.append(h('div.panel-scroll', null,
    h('h3', null, 'Voice'), h('div.row.wrap', null, voiceBtn, muteBtn),
    h('h3', null, 'Members'), list, invite, lockRow))

  function render () {
    const states = [...room.awareness.getStates()].filter(([id, s]) => s.user && id !== room.doc.clientID)
    const nodes = readTree(room.doc)
    const owner = room.role === 'owner'
    list.replaceChildren(...room.members.map(member => {
      const me = member.id === room.user.id
      const here = states.filter(([, s]) => s.user.id === member.id)
      const online = me || here.length > 0 || room.peers.some(p => p.userId === member.id)
      const inVoice = room.peers.some(p => p.userId === member.id && p.voice)
      const [client, state] = here[0] ?? []
      const file = me ? nodes.get(room.editor?.active()) : nodes.get(state?.file)
      return h(`li${online ? '' : '.offline'}`, null,
        avatar(member),
        h('div.who', null,
          h('strong', null, member.name + (me ? ' (you)' : '')),
          h('span.muted', null, member.banned ? 'Removed' : online ? (file ? file.path : 'Online') : 'Offline')),
        inVoice ? h('span.badge', { title: 'In voice chat' }, icon('Mic', 12)) : null,
        h('div.row', null,
          client !== undefined && button(room.editor.following() === client ? `Stop following ${member.name}` : `Follow ${member.name}`, { icon: room.editor.following() === client ? 'EyeOff' : 'Eye', iconOnly: true, kind: 'ghost', onclick: () => { room.editor.follow(client); room.actions.closeDrawers(); render() } }),
          owner && !me && !member.banned
            ? h('select', { 'aria-label': `Role of ${member.name}`, value: member.role, onchange: e => room.send({ t: 'role', userId: member.id, role: e.target.value }) }, h('option', { value: 'editor' }, 'Editor'), h('option', { value: 'viewer' }, 'Viewer'))
            : h('span.badge', null, member.role),
          owner && !me && (member.banned
            ? button(`Allow ${member.name} back`, { icon: 'Undo2', iconOnly: true, kind: 'ghost', onclick: () => room.send({ t: 'unban', userId: member.id }) })
            : button(`Remove ${member.name}`, { icon: 'UserX', iconOnly: true, kind: 'ghost', onclick: async () => { if (await ask('Remove from room', { message: `Remove ${member.name}? They will not be able to join again unless you allow it.`, confirm: 'Remove', danger: true })) room.send({ t: 'kick', userId: member.id }) } }))))
    }))
    invite.hidden = room.role === 'viewer'
    lockRow.hidden = !owner
    lock.checked = room.locked
    voiceBtn.replaceChildren(icon(room.voice.on ? 'PhoneOff' : 'Mic'), h('span', null, room.voice.on ? 'Leave voice' : 'Join voice'))
    muteBtn.hidden = !room.voice.on
    muteBtn.replaceChildren(icon(room.voice.muted ? 'Mic' : 'MicOff'), h('span', null, room.voice.muted ? 'Unmute' : 'Mute'))
  }
  return { render }
}

// ---------- Chat ----------
export function chatPanel (room, host) {
  const log = h('ol.chat', { 'aria-live': 'polite', 'aria-label': 'Messages' })
  const typing = h('p.typing', { role: 'status' })
  const input = h('input', { placeholder: 'Message the room', maxlength: 1000, 'aria-label': 'Message the room', autocomplete: 'off' })
  let lastSent = 0
  input.oninput = () => { if (Date.now() - lastSent > 1500) { lastSent = Date.now(); room.send({ t: 'typing' }) } }
  host.append(log, typing, h('form.composer', {
    onsubmit: e => {
      e.preventDefault()
      if (input.value.trim() && room.send({ t: 'chat', text: input.value })) input.value = ''
    },
  }, input, h('button.btn.icon.primary', { type: 'submit', 'aria-label': 'Send message' }, icon('SendHorizontal'))))

  const row = m => h('li', null, avatar(m, '.small'), h('div', null,
    h('p.meta', null, h('strong', null, m.name), h('time', null, time(m.created))), h('p', null, m.text)))
  const toBottom = () => { log.scrollTop = log.scrollHeight }
  return {
    typing,
    render () { log.replaceChildren(...room.chat.length ? room.chat.map(row) : [h('li.none', null, empty('MessageSquare', 'No messages yet', 'Say hello to the room.'))]); toBottom() },
    add (message) {
      room.chat.push(message)
      log.querySelector('.none')?.remove()
      const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80
      log.append(row(message))
      if (stick || message.userId === room.user.id) toBottom()
    },
  }
}

// ---------- Comments ----------
export function commentsPanel (room, host) {
  const list = h('ul.comments')
  const composer = h('div')
  let showResolved = false
  const toggle = h('label.check', null, h('input', { type: 'checkbox', onchange: e => { showResolved = e.target.checked; render() } }), h('span', null, 'Show resolved'))
  host.append(h('div.panel-scroll', null, composer, toggle, list))

  const replyForm = (placeholder, onSend, onCancel) => {
    const input = h('textarea', { rows: 2, placeholder, maxlength: 1000, 'aria-label': placeholder, onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit() } } })
    const form = h('form.stack.tight', { onsubmit: e => { e.preventDefault(); if (input.value.trim() && onSend(input.value)) input.value = '' } },
      input, h('div.row.end', null, onCancel && button('Cancel', { kind: 'ghost', class: 'small', onclick: onCancel }), h('button.btn.small', { type: 'submit' }, 'Comment')))
    return form
  }

  function start (line) {
    const fileId = room.editor.active()
    if (!fileId) return
    const anchor = room.editor.anchorFor(fileId, line)
    const file = readTree(room.doc).get(fileId)
    const close = () => composer.replaceChildren()
    composer.replaceChildren(h('div.thread.new', null,
      h('p.meta', null, h('strong', null, `${file.path}:${line}`)),
      replyForm('Comment on this line', text => { const ok = room.send({ t: 'comment', fileId, anchor, line, text }); if (ok) close(); return ok }, close)))
    composer.querySelector('textarea').focus()
  }

  function render () {
    const nodes = readTree(room.doc)
    const roots = room.comments.filter(c => !c.parent && (showResolved || !c.resolved))
    // Keep a half-written reply when someone else comments.
    const drafts = new Map([...list.querySelectorAll('textarea')].filter(t => t.value).map(t => [t.closest('[data-thread]').dataset.thread, [t.value, t === document.activeElement]]))
    list.replaceChildren(...roots.map(c => {
      const file = nodes.get(c.fileId)
      const line = file ? room.editor.lineOf(c.fileId, c.anchor, c.line) : c.line
      const body = m => h('div', null, h('p.meta', null, avatar(m, '.small'), h('strong', null, m.name), h('time', null, ago(m.created))), h('p', null, m.text))
      return h(`li.thread${c.resolved ? '.resolved' : ''}`, { 'data-thread': c.id },
        h('div.row.between', null,
          h('button.link', { type: 'button', disabled: !file, onclick: () => { room.editor.reveal(c.fileId, line); room.actions.closeDrawers() } }, file ? `${file.path}:${line}` : 'File deleted'),
          button(c.resolved ? 'Reopen' : 'Resolve', { icon: c.resolved ? 'RotateCcw' : 'Check', iconOnly: true, kind: 'ghost', onclick: () => room.send({ t: 'resolve', id: c.id, resolved: !c.resolved }) })),
        body(c), room.comments.filter(r => r.parent === c.id).map(body),
        replyForm('Reply', text => room.send({ t: 'comment', parent: c.id, text })))
    }))
    for (const [id, [value, focused]] of drafts) {
      const box = list.querySelector(`[data-thread="${id}"] textarea`)
      if (!box) continue
      box.value = value
      if (focused) box.focus()
    }
    if (!roots.length) list.append(h('li.none', null, empty('MessageCircle', 'No comments', 'Right-click a line and choose Add comment, or press Ctrl+Alt+M.')))
  }
  return { render, start }
}

// ---------- History ----------
export function historyPanel (room, host) {
  const list = h('ol.timeline')
  const label = h('input', { placeholder: 'Name this version (optional)', maxlength: 80, 'aria-label': 'Version name' })
  const form = h('form.composer.writes', { onsubmit: e => { e.preventDefault(); room.actions.save(label.value); label.value = '' } }, label, h('button.btn', { type: 'submit' }, 'Save'))
  host.append(form, h('div.panel-scroll', null, list))

  function render () {
    list.replaceChildren(...room.snapshots.length
      ? room.snapshots.map(s => h('li', null,
        h('div', null, h('strong', null, s.label), h('span.muted', null, `${s.author} · ${ago(s.created)}`)),
        h('div.row', null,
          button('Compare', { class: 'small', kind: 'ghost', onclick: () => room.send({ t: 'view', id: s.id }) }),
          room.canEdit() && button('Restore', { class: 'small', onclick: () => restore(s) }))))
      : [h('li.none', null, empty('History', 'No versions yet', 'A snapshot is saved every few minutes while people edit, or save one now.'))])
  }

  async function restore (s) {
    if (await ask('Restore version', { message: `Replace the project with “${s.label}” from ${ago(s.created)}? The current state is saved first, so you can return to it.`, confirm: 'Restore' })) room.send({ t: 'restore', id: s.id })
  }

  // Side-by-side difference between a saved version and the project now.
  function compare (label, saved) {
    const { monaco } = room.editor
    const now = exportProject(room.doc)
    const paths = [...new Set([...saved, ...now].filter(f => f.type === 'file').map(f => f.path))].sort()
    const contentOf = (files, path) => files.find(f => f.type === 'file' && f.path === path)?.content ?? ''
    const changed = paths.filter(p => contentOf(saved, p) !== contentOf(now, p))
    if (!changed.length) return room.actions.toast('This version is identical to the current project.')
    const select = h('select', { 'aria-label': 'File to compare', onchange: () => load() }, changed.map(p => h('option', { value: p }, p)))
    const box = h('div.diff')
    let diff, original, modified
    const dispose = () => { diff.dispose(); original.dispose(); modified.dispose() }
    modal(`Changes since “${label}”`, [h('p.muted', null, 'Left: saved version. Right: now.'), select, box], { wide: true, onClose: dispose })
    diff = monaco.editor.createDiffEditor(box, { readOnly: true, automaticLayout: true, renderSideBySide: innerWidth > 720, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false })
    function load () {
      const old = [original, modified]
      original = monaco.editor.createModel(contentOf(saved, select.value))
      modified = monaco.editor.createModel(contentOf(now, select.value))
      diff.setModel({ original, modified })
      old.forEach(m => m?.dispose())
    }
    load()
  }

  return { render, compare }
}
