// One list of commands for the palette, keyboard shortcuts, menus and extensions.
// Shortcuts are checked before Monaco sees the key, so a person's own bindings always win.
import { api, button, h, icon, modal, toast } from '../ui.js'

const CODES = { Backslash: '\\', Backquote: '`', Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Space: 'Space' }

// "Ctrl+Shift+P" from a key event; Cmd counts as Ctrl so shortcuts read the same on a Mac.
export function keyOf (e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null
  const name = /^Key[A-Z]$/.test(e.code) ? e.code[3] : /^Digit\d$/.test(e.code) ? e.code[5] : CODES[e.code] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key)
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', name].filter(Boolean).join('+')
}

export function createCommands (room) {
  const list = new Map() // id -> {id, title, category, run, key, when}
  let recording = null

  const userKeys = () => room.user.settings.keys ?? {}
  const keyFor = id => (Object.hasOwn(userKeys(), id) ? userKeys()[id] : list.get(id)?.key ?? '')

  function register (id, title, run, { key = '', category = 'CodeRoom', when } = {}) {
    const previous = list.get(id) // an extension may replace a command; turning it off restores the original
    const command = { id, title, category, run, key, when }
    list.set(id, command)
    return () => { if (list.get(id) === command) previous ? list.set(id, previous) : list.delete(id) }
  }

  function run (id) {
    if (id.startsWith('editor:')) return room.editor.editor.getAction(id.slice(7))?.run()
    const command = list.get(id)
    if (!command) return
    try { return command.run() } catch (error) { console.error(error); toast(error.message, 'err') }
  }

  // Everything the palette can show: room commands, then the editor's own actions.
  const all = () => {
    const own = [...list.values()].map(c => ({ ...c, key: keyFor(c.id) }))
    const editor = room.editor.actions()
      .filter(a => !a.id.startsWith('coderoom.') && a.label)
      .map(a => ({ id: `editor:${a.id}`, title: a.label, category: 'Editor', key: keyFor(`editor:${a.id}`) }))
    return [...own, ...editor]
  }

  const inEditor = target => !!target.closest?.('.monaco-editor')
  const typing = target => !inEditor(target) && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

  const onKey = e => {
    if (recording) return
    const key = keyOf(e)
    if (!key) return
    // Plain keys in a text box are typing, not shortcuts.
    if (typing(e.target) && !/^(Ctrl|Alt)\+|^F\d/.test(key)) return
    for (const c of all()) {
      if (c.key !== key) continue
      const editorOnly = c.when === 'editor' || c.id.startsWith('editor:')
      if (editorOnly && !inEditor(e.target)) continue
      if (c.when === 'can-edit' && !room.canEdit()) continue
      e.preventDefault()
      e.stopPropagation()
      run(c.id)
      return
    }
  }
  addEventListener('keydown', onKey, true)

  // ---------- Palette: ">" for commands, otherwise files ----------
  function palette (startWith = '>') {
    const input = h('input', { value: startWith, 'aria-label': 'Command or file name', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', autocomplete: 'off' })
    const listEl = h('ul.quick', { id: 'palette-list', role: 'listbox' })
    let items = []
    let at = 0
    let close
    const files = () => [...room.tree().values()].filter(n => n.type === 'file').sort((a, b) => a.path.localeCompare(b.path))
    const match = (text, query) => query.split(/\s+/).every(word => text.toLowerCase().includes(word.toLowerCase()))
    const draw = () => {
      const value = input.value
      if (value.startsWith('>')) {
        const query = value.slice(1).trim()
        items = all().filter(c => match(`${c.category}: ${c.title}`, query)).sort((a, b) => (a.category === 'Editor') - (b.category === 'Editor') || a.title.localeCompare(b.title)).slice(0, 60)
          .map(c => ({ label: `${c.category}: ${c.title}`, key: c.key, run: () => run(c.id) }))
      } else {
        items = files().filter(n => match(n.path, value)).slice(0, 30).map(n => ({ label: n.path, icon: 'File', run: () => room.editor.show(n.id, { focusEditor: true }) }))
      }
      at = Math.min(at, Math.max(0, items.length - 1))
      // Focus stays in the input; the active option is announced through aria-activedescendant.
      listEl.replaceChildren(...items.length ? items.map((item, i) => h('li.option', { role: 'option', id: `palette-${i}`, 'aria-selected': String(i === at), onclick: () => pick(i) },
        item.icon && icon(item.icon, 14), h('span', null, item.label), item.key ? h('kbd', null, item.key) : null))
        : [h('li.none', { role: 'presentation' }, h('p.muted', null, input.value.startsWith('>') ? 'No matching commands' : 'No matching files'))])
      if (items.length) input.setAttribute('aria-activedescendant', `palette-${at}`)
      else input.removeAttribute('aria-activedescendant')
      listEl.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    }
    const pick = i => { const item = items[i]; close(); item?.run() }
    input.oninput = () => { at = 0; draw() }
    input.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        at = (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % Math.max(1, items.length)
        draw()
      }
      if (e.key === 'Enter') { e.preventDefault(); pick(at) }
    }
    close = modal(startWith === '>' ? 'Command palette' : 'Go to file', [input, listEl, h('p.muted.hint', null, 'Type > for commands. Arrow keys to choose, Enter to run.')])
    draw()
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }

  // ---------- Keyboard shortcut editor ----------
  async function saveKeys (keys) {
    room.user.settings.keys = keys
    try { room.user.settings = (await api('PATCH', 'me', { settings: { keys } })).user.settings } catch (error) { toast(error.message, 'err') }
  }

  function keybindings () {
    const search = h('input', { placeholder: 'Search commands or keys', 'aria-label': 'Search shortcuts' })
    const body = h('tbody')
    const draw = () => {
      const q = search.value.toLowerCase()
      const rows = all().filter(c => `${c.category} ${c.title} ${c.key}`.toLowerCase().includes(q)).sort((a, b) => (a.category === 'Editor') - (b.category === 'Editor') || a.title.localeCompare(b.title)).slice(0, 200)
      body.replaceChildren(...rows.map(c => {
        const changed = Object.hasOwn(userKeys(), c.id)
        return h('tr', null,
          h('td', null, h('span.muted', null, `${c.category}: `), c.title),
          h('td', null, c.key ? h('kbd', null, c.key) : h('span.muted', null, 'none'), changed ? h('span.badge', null, 'Changed') : null),
          h('td.actions', null,
            button(`Change shortcut for ${c.title}`, { icon: 'Pencil', iconOnly: true, kind: 'ghost', onclick: e => record(c, e.currentTarget) }),
            changed && button(`Reset shortcut for ${c.title}`, { icon: 'RotateCcw', iconOnly: true, kind: 'ghost', onclick: async () => { const keys = { ...userKeys() }; delete keys[c.id]; await saveKeys(keys); draw() } }),
            c.key && button(`Remove shortcut for ${c.title}`, { icon: 'Trash2', iconOnly: true, kind: 'ghost', onclick: async () => { await saveKeys({ ...userKeys(), [c.id]: '' }); draw() } })))
      }))
    }
    function record (command, cell) {
      const hint = h('div.recording', { role: 'status' }, icon('Keyboard'), h('span', null, `Press the new shortcut for “${command.title}”. Escape cancels.`))
      cell.closest('table').before(hint)
      recording = async e => {
        if (e.key === 'Escape') { stopRecording(); return }
        const key = keyOf(e)
        if (!key) return
        e.preventDefault()
        e.stopPropagation()
        if (!/^(Ctrl|Alt)\+|^F\d|^Shift\+F\d/.test(key)) return toast('Use Ctrl or Alt with a key, or a function key.', 'err')
        stopRecording()
        const clash = all().find(c => c.key === key && c.id !== command.id)
        await saveKeys({ ...userKeys(), [command.id]: key })
        if (clash) toast(`${key} is also used by “${clash.title}”. The first match runs.`)
        draw()
      }
      const stopRecording = () => { removeEventListener('keydown', recording, true); recording = null; hint.remove() }
      addEventListener('keydown', recording, true)
    }
    search.oninput = draw
    modal('Keyboard shortcuts', [search, h('table.keytable', null, h('thead', null, h('tr', null, h('th', null, 'Command'), h('th', null, 'Shortcut'), h('th', null, h('span.sr', null, 'Actions')))), body)], { wide: true, onClose: () => { if (recording) removeEventListener('keydown', recording, true); recording = null } })
    draw()
    search.focus()
  }

  return { register, run, all, keyFor, palette, keybindings, destroy: () => removeEventListener('keydown', onKey, true) }
}
