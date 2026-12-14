// Monaco in one or two side-by-side groups, each with its own tabs. Every open file is one Monaco model bound
// to its Y.Text; a file shown in both groups is bound to both editors. Also: per-user undo, remote cursors,
// decorations from other parts of the room (comments, breakpoints, extensions) and follow mode.
import * as monaco from 'monaco-editor'
import { MonacoBinding } from 'y-monaco'
import * as Y from 'yjs'
import { reindent, tidyPython } from '../../shared/format.js'
import { readTree, replaceText, textOf } from '../../shared/tree.js'
import { button, empty, h, icon, theme, toast } from '../ui.js'

self.MonacoEnvironment = {
  getWorkerUrl (_id, label) {
    const worker = { typescript: 'ts', javascript: 'ts', json: 'json', css: 'css', scss: 'css', less: 'css', html: 'html' }[label] ?? 'editor'
    return `/assets/${worker}.worker.js`
  },
}

// Same colours as the CSS tokens.
for (const [name, base, bg, gutter, line, border] of [
  ['coderoom-dark', 'vs-dark', '#0f1115', '#6b7383', '#161a21', '#262b35'],
  ['coderoom-light', 'vs', '#ffffff', '#6b7280', '#f4f5f8', '#dde0e6'],
]) {
  monaco.editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [],
    colors: {
      'editor.background': bg,
      'editorLineNumber.foreground': gutter,
      'editor.lineHighlightBackground': line,
      'editor.lineHighlightBorder': '#00000000',
      'editorWidget.border': border,
    },
  })
}

for (const language of ['cpp', 'java', 'python']) {
  monaco.languages.registerDocumentFormattingEditProvider(language, {
    provideDocumentFormattingEdits (model, options) {
      const code = model.getValue()
      const next = language === 'python' ? tidyPython(code, options.tabSize) : reindent(code, ' '.repeat(options.tabSize))
      return next === code ? [] : [{ range: model.getFullModelRange(), text: next }]
    },
  })
}

export const languageFor = name => {
  const ext = `.${name.split('.').pop().toLowerCase()}`
  return monaco.languages.getLanguages().find(l => l.extensions?.includes(ext))?.id ?? 'plaintext'
}

export const languageLabel = name => {
  const id = languageFor(name)
  return monaco.languages.getLanguages().find(l => l.id === id)?.aliases?.[0] ?? 'Plain Text'
}

const cssString = s => `"${[...String(s)].map(c => /[A-Za-z0-9 ]/.test(c) ? c : `\\${c.codePointAt(0).toString(16)} `).join('')}"`

export function createEditor (room, { host, onStatus, onFile, onScroll }) {
  const { doc, awareness } = room
  let prefs = { fontSize: 14, tabSize: 2, minimap: true, wordWrap: false, lineNumbers: true, ...room.user.settings }
  const narrow = () => matchMedia('(max-width: 720px)').matches
  const groupsEl = h('div.groups')
  host.append(groupsEl)

  const groups = [] // {index, el, tabs, mount, blank, editor, open, active, states, marks}
  const views = new Map() // file id -> {model, undo}
  const bindings = new Map() // file id -> binding
  const decorators = new Map() // name -> (fileId, model) => decorations
  const editorHooks = [] // extensions that configure every editor, including ones made by a split
  let focused = null
  let following = null
  const storageKey = `tabs:${room.id}`

  const options = () => ({
    fontSize: prefs.fontSize,
    tabSize: prefs.tabSize,
    wordWrap: prefs.wordWrap || narrow() ? 'on' : 'off',
    minimap: { enabled: prefs.minimap && !narrow() && groups.length < 2 },
    lineNumbers: prefs.lineNumbers === false ? 'off' : 'on',
    lineNumbersMinChars: narrow() ? 2 : 4,
    readOnly: !room.canEdit(),
  })

  const view = id => {
    let v = views.get(id)
    if (!v) {
      const node = readTree(doc).get(id)
      const model = monaco.editor.createModel(textOf(doc, id).toString(), languageFor(node.name), monaco.Uri.parse(`file:///${id}/${encodeURIComponent(node.name)}`))
      model.setEOL(monaco.editor.EndOfLineSequence.LF) // Windows would otherwise use CRLF and shift every offset
      model.updateOptions({ tabSize: prefs.tabSize })
      views.set(id, v = { model, undo: new Y.UndoManager(textOf(doc, id), { trackedOrigins: new Set() }) })
    }
    return v
  }

  // Wraps y-monaco to fix three things: it redraws cursors from inside Monaco's own events (recursive
  // decoration errors), never removes its selection listeners, and leaves cursors behind on destroy.
  function bind (ytext, model, editors) {
    const selections = []
    const originals = editors.map(e => e.onDidChangeCursorSelection)
    editors.forEach((e, i) => { e.onDidChangeCursorSelection = fn => { const d = originals[i].call(e, fn); selections.push(d); return d } })
    const made = new MonacoBinding(ytext, model, new Set(editors), awareness)
    editors.forEach((e, i) => { e.onDidChangeCursorSelection = originals[i] })
    const render = made._rerenderDecorations
    let queued = 0
    awareness.off('change', render)
    made._rerenderDecorations = () => { queued ||= setTimeout(() => { queued = 0; render() }) }
    awareness.on('change', made._rerenderDecorations)
    made._rerenderDecorations()
    made.release = () => {
      clearTimeout(queued)
      selections.forEach(d => d.dispose())
      for (const e of editors) if (e.getModel() === model) e.deltaDecorations(made._decorations.get(e) ?? [], [])
      made.destroy()
    }
    return made
  }

  // Binds a file to exactly the editors that show it now.
  function rebind (id) {
    if (!id) return
    const v = views.get(id)
    const old = bindings.get(id)
    if (old) {
      v?.undo.removeTrackedOrigin(old)
      old.release()
      bindings.delete(id)
    }
    const editors = groups.filter(g => g.active === id).map(g => g.editor)
    if (!editors.length || !v || !textOf(doc, id)) return
    const made = bind(textOf(doc, id), v.model, editors)
    v.undo.addTrackedOrigin(made)
    bindings.set(id, made)
  }

  function createGroup () {
    const index = groups.length
    const tabs = h('nav.tabs', { 'aria-label': index ? 'Open files, right group' : 'Open files' })
    const mount = h('div.monaco-host')
    const blank = empty('FileCode', 'No file open', 'Pick a file in the explorer, or press Ctrl+P.')
    const tools = h('div.row.tools', null,
      index === 0
        ? button('Split editor', { icon: 'Columns2', iconOnly: true, kind: 'ghost', title: 'Split editor (Ctrl+\\)', onclick: () => split() })
        : button('Close this group', { icon: 'X', iconOnly: true, kind: 'ghost', onclick: () => closeGroup() }),
      button('More editor actions', { icon: 'Ellipsis', iconOnly: true, kind: 'ghost', onclick: e => { focus(g); room.actions.editorMenu(e.currentTarget) } }))
    const el = h('section.group', { 'aria-label': index ? 'Right editor group' : 'Editor' },
      h('div.editor-bar', { 'data-area': `tabs-${index}` }, tabs, tools),
      h('div.editor-host', { 'data-area': `editor-${index}` }, mount, blank))
    groupsEl.append(el)
    const editor = monaco.editor.create(mount, {
      model: null,
      theme: `coderoom-${theme()}`,
      fontFamily: "'JetBrains Mono', Consolas, monospace",
      automaticLayout: true,
      glyphMargin: true,
      fixedOverflowWidgets: true,
      scrollBeyondLastLine: false,
      padding: { top: 8 },
      ariaLabel: index ? 'Shared code editor, right group' : 'Shared code editor',
      ...options(),
    })
    const g = { index, el, tabs, mount, blank, editor, open: [], active: null, states: new Map(), marks: editor.createDecorationsCollection() }
    groups.push(g)
    mount.hidden = true

    editor.onDidFocusEditorText(() => focus(g))
    editor.onDidScrollChange(() => { if (g === focused) viewSoon(); onScroll?.() })
    editor.onDidChangeCursorPosition(() => { if (g === focused) { viewSoon(); onStatus() } })
    editor.onDidChangeModelContent(e => {
      // Only the person typing has focus, so remote edits do not count as typing.
      if (editor.hasTextFocus() && !e.isFlush) room.actions.typing()
      onStatus()
    })
    editor.onMouseDown(e => {
      const { type, position } = e.target
      if (!g.active || !position) return
      if (type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) room.actions.gutter(g.active, position.lineNumber)
      if (type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS && e.target.element?.classList.contains('comment-mark')) room.actions.showComments(g.active, position.lineNumber)
    })
    for (const [id, label, run] of [
      ['coderoom.comment', 'Add comment on this line', () => room.actions.comment(editor.getPosition().lineNumber)],
      ['coderoom.breakpoint', 'Toggle breakpoint', () => room.actions.gutter(g.active, editor.getPosition().lineNumber)],
      ['coderoom.explain', 'AI: Explain this code', () => room.commands.run('ai.explain')],
      ['coderoom.fix', 'AI: Fix this file', () => room.commands.run('ai.fix')],
    ]) editor.addAction({ id, label, contextMenuGroupId: id.includes('.ai') || id.endsWith('explain') || id.endsWith('fix') ? '1_ai' : 'navigation', run })
    for (const hook of editorHooks) hook.add(editor)
    return g
  }

  function focus (g) {
    if (focused === g) return
    focused = g
    groups.forEach(x => x.el.classList.toggle('focused', x === g && groups.length > 1))
    awareness.setLocalStateField('file', g.active)
    publishView()
    onStatus()
    onFile()
  }

  function show (id, { group = focused, focusEditor = false } = {}) {
    const node = readTree(doc).get(id)
    if (!node || node.type !== 'file' || !textOf(doc, id)) return
    const g = group
    if (!g.open.includes(id)) g.open.push(id)
    if (g.active !== id) {
      const previous = g.active
      if (previous) g.states.set(previous, g.editor.saveViewState())
      g.active = id
      g.editor.setModel(view(id).model)
      rebind(previous)
      rebind(id)
      if (g.states.get(id)) g.editor.restoreViewState(g.states.get(id))
      else g.editor.setPosition({ lineNumber: 1, column: 1 })
    }
    g.mount.hidden = false
    g.blank.hidden = true
    if (g === focused) {
      awareness.setLocalStateField('file', id)
      publishView()
    }
    if (focusEditor) g.editor.focus()
    renderTabs(g)
    refreshDecorations()
    onStatus()
    onFile()
  }

  function close (id, g = focused) {
    const at = g.open.indexOf(id)
    if (at < 0) return
    g.open.splice(at, 1)
    g.states.delete(id)
    if (g.active === id) {
      const nextId = g.open[at] ?? g.open[at - 1]
      if (nextId) return show(nextId, { group: g })
      g.active = null
      g.editor.setModel(null)
      rebind(id)
      if (g.index === 1) return closeGroup()
      g.mount.hidden = true
      g.blank.hidden = false
      if (g === focused) awareness.setLocalStateField('file', null)
      onStatus()
      onFile()
    }
    renderTabs(g)
  }

  function split () {
    if (groups.length > 1) return focus(groups[1 - focused.index])
    const source = focused
    const g = createGroup()
    groups[0].editor.updateOptions({ minimap: { enabled: false } })
    groupsEl.classList.add('split')
    if (source.active) show(source.active, { group: g })
    focus(g)
    g.editor.focus()
    save()
  }

  function closeGroup () {
    const g = groups[1]
    if (!g) return
    const active = g.active
    g.active = null
    g.editor.dispose()
    g.el.remove()
    groups.pop()
    rebind(active)
    groupsEl.classList.remove('split')
    groups[0].editor.updateOptions(options())
    focused = null
    focus(groups[0])
    save()
  }

  const save = () => sessionStorage.setItem(storageKey, JSON.stringify(groups.map(g => ({ open: g.open, active: g.active }))))

  function renderTabs (g) {
    const nodes = readTree(doc)
    g.tabs.replaceChildren(...g.open.map(id => h(`div.tab${id === g.active ? '.active' : ''}`, null,
      h('button.tab-name', { type: 'button', 'aria-current': id === g.active ? 'page' : null, title: nodes.get(id)?.path, onclick: () => { stopFollow(); focus(g); show(id, { focusEditor: true }) }, onauxclick: e => e.button === 1 && close(id, g) }, icon('File', 14), h('span', null, nodes.get(id)?.name ?? '')),
      button(`Close ${nodes.get(id)?.name}`, { icon: 'X', iconOnly: true, kind: 'ghost', onclick: () => close(id, g) }))))
    save()
    g.tabs.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // Called when files are added, renamed, moved or deleted by anyone.
  function syncTree () {
    const nodes = readTree(doc)
    for (const [id, v] of views) {
      if (!nodes.has(id)) continue
      const language = languageFor(nodes.get(id).name)
      if (v.model.getLanguageId() !== language) monaco.editor.setModelLanguage(v.model, language)
    }
    for (const g of [...groups].reverse()) for (const id of [...g.open]) if (!nodes.has(id)) close(id, g)
    for (const [id, v] of views) {
      if (nodes.has(id)) continue
      rebind(id)
      v.model.dispose()
      v.undo.destroy()
      views.delete(id)
    }
    groups.forEach(renderTabs)
    onStatus()
  }

  // ---------- Presence ----------
  const publishView = () => {
    const range = focused.editor.getVisibleRanges()[0]
    awareness.setLocalStateField('view', { line: range?.startLineNumber ?? 1, cursor: focused.editor.getPosition()?.lineNumber ?? 1 })
  }
  let viewTimer = null
  const viewSoon = () => { viewTimer ??= setTimeout(() => { viewTimer = null; if (focused?.active) publishView() }, 100) }

  const styles = h('style')
  document.head.append(styles)
  const paintCursors = () => {
    let css = ''
    for (const [client, state] of awareness.getStates()) {
      if (client === doc.clientID || !/^#[0-9a-f]{6}$/i.test(state.user?.color)) continue
      const { color, name } = state.user
      css += `.yRemoteSelection-${client}{background:${color}44}.yRemoteSelectionHead-${client}{border-color:${color}}.yRemoteSelectionHead-${client}::after{content:${cssString(name)};background:${color}}`
    }
    if (styles.textContent !== css) styles.textContent = css
  }

  // ---------- Follow ----------
  function applyFollow () {
    if (following === null) return
    const state = awareness.getStates().get(following)
    if (!state) return stopFollow(true)
    if (state.file && state.file !== focused.active) show(state.file)
    if (state.file === focused.active && state.view) {
      const { editor } = focused
      editor.setScrollTop(editor.getTopForLineNumber(state.view.line))
      const visible = editor.getVisibleRanges()[0]
      if (visible && (state.view.cursor < visible.startLineNumber || state.view.cursor > visible.endLineNumber)) editor.revealLineInCenter(state.view.cursor)
    }
  }
  function follow (client) {
    following = following === client ? null : client
    applyFollow()
    onStatus()
  }
  function stopFollow (left) {
    if (following === null) return
    following = null
    if (left === true) toast('The person you were following left.')
    onStatus()
  }
  // Any input of your own ends follow mode.
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) host.addEventListener(type, () => stopFollow(), { capture: true, passive: true })

  // ---------- Decorations from the rest of the room ----------
  function refreshDecorations () {
    for (const g of groups) {
      const model = g.active && views.get(g.active)?.model
      if (!model) { g.marks.clear(); continue }
      const all = []
      for (const fn of decorators.values()) {
        try { all.push(...fn(g.active, model)) } catch (error) { console.error(error) }
      }
      g.marks.set(all)
    }
  }
  let decorateTimer = 0
  const decorateSoon = () => { decorateTimer ||= setTimeout(() => { decorateTimer = 0; refreshDecorations() }, 250) }

  // Line of a position stored as a Yjs relative position (comments, breakpoints), so it moves with edits.
  const lineOf = (fileId, anchor, fallback = 1) => {
    try {
      const at = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(JSON.parse(anchor)), doc)
      const text = textOf(doc, fileId)
      if (at && text && at.type === text) return text.toString().slice(0, at.index).split('\n').length
    } catch {}
    return fallback
  }

  awareness.on('change', () => { paintCursors(); applyFollow() })
  const retheme = () => monaco.editor.setTheme(`coderoom-${theme()}`)
  addEventListener('themechange', retheme)

  // ---------- Start ----------
  createGroup()
  focused = groups[0]
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
  const first = Array.isArray(saved) ? saved[0] : saved
  if (first) {
    for (const id of first.open ?? []) if (textOf(doc, id)) groups[0].open.push(id)
    if (textOf(doc, first.active)) show(first.active)
  }
  if (!groups[0].active) {
    const pick = [...readTree(doc).values()].filter(n => n.type === 'file').sort((a, b) => Number(b.name === 'main.js') - Number(a.name === 'main.js') || a.path.localeCompare(b.path))[0]
    if (pick) show(pick.id)
    else renderTabs(groups[0])
  }
  if (!groups[0].active) groups[0].blank.hidden = false
  else groups[0].blank.hidden = true
  document.fonts.load("14px 'JetBrains Mono'").then(() => monaco.editor.remeasureFonts()) // otherwise remote cursors drift

  const api = {
    monaco,
    get editor () { return focused.editor },
    editors: () => groups.map(g => g.editor),
    fileOf: editor => groups.find(g => g.editor === editor)?.active ?? null,
    editorFor: fileId => groups.find(g => g === focused && g.active === fileId)?.editor ?? groups.find(g => g.active === fileId)?.editor ?? null,
    model: id => (textOf(doc, id) ? view(id).model : null),
    show,
    close: id => close(id ?? focused.active),
    split,
    syncTree,
    follow,
    following: () => following,
    stopFollow,
    active: () => focused.active,
    groupCount: () => groups.length,
    undo: () => room.canEdit() && views.get(focused.active)?.undo.undo(),
    redo: () => room.canEdit() && views.get(focused.active)?.undo.redo(),
    decorate (name, fn) { if (fn) decorators.set(name, fn); else decorators.delete(name); decorateSoon() },
    refreshDecorations: decorateSoon,
    onEditor (add, remove) {
      const hook = { add, remove }
      editorHooks.push(hook)
      groups.forEach(g => add(g.editor))
      return () => { editorHooks.splice(editorHooks.indexOf(hook), 1); groups.forEach(g => remove?.(g.editor)) }
    },
    lineOf,
    anchorFor (fileId, line) {
      const model = view(fileId).model
      return JSON.stringify(Y.createRelativePositionFromTypeIndex(textOf(doc, fileId), model.getOffsetAt({ lineNumber: line, column: 1 })))
    },
    applyPrefs (next) {
      prefs = { ...prefs, ...next }
      for (const v of views.values()) v.model.updateOptions({ tabSize: prefs.tabSize })
      groups.forEach(g => g.editor.updateOptions(options()))
    },
    applyRole () { groups.forEach(g => g.editor.updateOptions({ readOnly: !room.canEdit() })) },
    // Replaces a file's text as an edit of this person's, so Ctrl+Z can take it back.
    applyText (id, text) {
      if (!room.canEdit() || !textOf(doc, id)) return false
      if (!bindings.get(id)) show(id)
      // Its own undo step, even if the person typed a moment before.
      const { undo } = view(id)
      undo.stopCapturing()
      doc.transact(() => replaceText(textOf(doc, id), text), bindings.get(id))
      undo.stopCapturing()
      return true
    },
    selection () {
      const model = focused.editor.getModel()
      const sel = focused.editor.getSelection()
      return model && sel && !sel.isEmpty() ? model.getValueInRange(sel) : ''
    },
    reveal (id, line, col = 1, length = 0) {
      stopFollow()
      show(id)
      const { editor } = focused
      editor.revealLineInCenter(line)
      editor.setSelection(new monaco.Selection(line, col, line, col + length))
      editor.focus()
    },
    format: () => focused.editor.getAction('editor.action.formatDocument')?.run(),
    find: replace => { focused.editor.focus(); focused.editor.getAction(replace ? 'editor.action.startFindReplaceAction' : 'actions.find').run() },
    actions: () => focused.editor.getSupportedActions(),
    destroy () {
      removeEventListener('themechange', retheme)
      clearTimeout(viewTimer)
      clearTimeout(decorateTimer)
      for (const id of [...bindings.keys()]) { bindings.get(id).release(); bindings.delete(id) }
      groups.forEach(g => g.editor.dispose())
      for (const v of views.values()) { v.model.dispose(); v.undo.destroy() }
      styles.remove()
    },
  }
  return api
}
