// Monaco, tabs, Yjs bindings, per-user undo, remote cursors, comment markers and follow.
import * as monaco from 'monaco-editor'
import { MonacoBinding } from 'y-monaco'
import * as Y from 'yjs'
import { reindent, tidyPython } from '../../shared/format.js'
import { readTree, textOf } from '../../shared/tree.js'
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

// Small starter snippets so completion is useful beyond words already in the file.
const snippets = {
  python: [['for', 'for ${1:i} in range(${2:n}):\n\t$0'], ['def', 'def ${1:name}(${2:args}):\n\t$0'], ['main', 'if __name__ == "__main__":\n\t$0']],
  cpp: [['main', '#include <iostream>\n\nint main() {\n\t$0\n\treturn 0;\n}'], ['for', 'for (int ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}'], ['cout', 'std::cout << $0 << std::endl;']],
  java: [['main', 'public static void main(String[] args) {\n\t$0\n}'], ['for', 'for (int ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}'], ['sout', 'System.out.println($0);']],
}
for (const [language, list] of Object.entries(snippets)) {
  monaco.languages.registerCompletionItemProvider(language, {
    provideCompletionItems (model, position) {
      const word = model.getWordUntilPosition(position)
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      return { suggestions: list.map(([label, insertText]) => ({ label, insertText, range, kind: monaco.languages.CompletionItemKind.Snippet, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet })) }
    },
  })
}

const languageFor = name => {
  const ext = `.${name.split('.').pop().toLowerCase()}`
  return monaco.languages.getLanguages().find(l => l.extensions?.includes(ext))?.id ?? 'plaintext'
}

export const languageLabel = name => {
  const id = languageFor(name)
  return monaco.languages.getLanguages().find(l => l.id === id)?.aliases?.[0] ?? 'Plain Text'
}

const cssString = s => `"${[...String(s)].map(c => /[A-Za-z0-9 ]/.test(c) ? c : `\\${c.codePointAt(0).toString(16)} `).join('')}"`

export function createEditor (room, { tabs, host, onStatus, onFile }) {
  const { doc, awareness } = room
  const prefs = { fontSize: 14, tabSize: 2, minimap: true, wordWrap: false, ...room.user.settings }
  const narrow = matchMedia('(max-width: 720px)').matches
  const mount = h('div.monaco-host')
  const blank = empty('FileCode', 'No file open', 'Pick a file in the explorer, or create one.')
  host.append(mount, blank)

  const editor = monaco.editor.create(mount, {
    model: null,
    theme: `coderoom-${theme()}`,
    fontFamily: "'JetBrains Mono', Consolas, monospace",
    fontSize: prefs.fontSize,
    tabSize: prefs.tabSize,
    wordWrap: prefs.wordWrap || narrow ? 'on' : 'off',
    minimap: { enabled: prefs.minimap && !narrow },
    automaticLayout: true,
    glyphMargin: true,
    fixedOverflowWidgets: true,
    lineNumbersMinChars: narrow ? 2 : 4,
    scrollBeyondLastLine: false,
    padding: { top: 8 },
    ariaLabel: 'Shared code editor',
    readOnly: !room.canEdit(),
  })
  // Fonts load after the editor measures characters; without this, remote cursors drift.
  document.fonts.load("14px 'JetBrains Mono'").then(() => monaco.editor.remeasureFonts())

  const open = [] // file ids, in tab order
  const views = new Map() // id -> {model, undo, state}
  let active = null
  let binding = null
  let following = null
  const storageKey = `tabs:${room.id}`

  const view = id => {
    let v = views.get(id)
    if (!v) {
      const node = readTree(doc).get(id)
      const model = monaco.editor.createModel(textOf(doc, id).toString(), languageFor(node.name), monaco.Uri.parse(`file:///${id}/${encodeURIComponent(node.name)}`))
      model.setEOL(monaco.editor.EndOfLineSequence.LF) // Windows would otherwise use CRLF and shift every offset
      model.updateOptions({ tabSize: prefs.tabSize })
      views.set(id, v = { model, undo: new Y.UndoManager(textOf(doc, id), { trackedOrigins: new Set() }), state: null })
    }
    return v
  }

  // Wraps y-monaco to fix three things: it redraws cursors from inside Monaco's own events (recursive
  // decoration errors), never removes its selection listener, and leaves cursors behind on destroy.
  function bind (ytext, model) {
    const listen = editor.onDidChangeCursorSelection
    let selection
    editor.onDidChangeCursorSelection = fn => (selection = listen.call(editor, fn))
    const made = new MonacoBinding(ytext, model, new Set([editor]), awareness)
    editor.onDidChangeCursorSelection = listen
    const render = made._rerenderDecorations
    let queued = 0
    awareness.off('change', render)
    made._rerenderDecorations = () => { queued ||= setTimeout(() => { queued = 0; render() }) }
    awareness.on('change', made._rerenderDecorations)
    made._rerenderDecorations()
    made.release = () => {
      clearTimeout(queued)
      selection?.dispose()
      if (editor.getModel() === model) editor.deltaDecorations(made._decorations.get(editor) ?? [], [])
      made.destroy()
    }
    return made
  }

  const unbind = () => {
    if (!binding) return
    const v = views.get(active)
    if (v) {
      v.state = editor.saveViewState()
      v.undo.removeTrackedOrigin(binding)
    }
    binding.release()
    binding = null
  }

  function show (id) {
    const node = readTree(doc).get(id)
    if (!node || node.type !== 'file' || !textOf(doc, id)) return
    if (!open.includes(id)) open.push(id)
    if (active !== id || !binding) {
      unbind()
      active = id
      const v = view(id)
      editor.setModel(v.model)
      binding = bind(textOf(doc, id), v.model)
      v.undo.addTrackedOrigin(binding)
      if (v.state) editor.restoreViewState(v.state)
      else editor.setPosition({ lineNumber: 1, column: 1 })
      awareness.setLocalStateField('file', id)
      publishView()
    }
    mount.hidden = false
    blank.hidden = true
    renderTabs()
    refreshDecorations()
    onStatus()
    onFile()
  }

  function close (id) {
    const at = open.indexOf(id)
    if (at < 0) return
    open.splice(at, 1)
    if (active === id) {
      unbind()
      active = null
      const nextId = open[at] ?? open[at - 1]
      if (nextId) return show(nextId)
      editor.setModel(null)
      mount.hidden = true
      blank.hidden = false
      awareness.setLocalStateField('file', null)
      onStatus()
      onFile()
    }
    renderTabs()
  }

  function renderTabs () {
    const nodes = readTree(doc)
    tabs.replaceChildren(...open.map(id => h(`div.tab${id === active ? '.active' : ''}`, { role: 'presentation' },
      h('button.tab-name', { type: 'button', role: 'tab', 'aria-selected': String(id === active), title: nodes.get(id)?.path, onclick: () => { stopFollow(); show(id); editor.focus() }, onauxclick: e => e.button === 1 && close(id) }, icon('File', 14), h('span', null, nodes.get(id)?.name ?? '')),
      button(`Close ${nodes.get(id)?.name}`, { icon: 'X', iconOnly: true, kind: 'ghost', onclick: () => close(id) }))))
    sessionStorage.setItem(storageKey, JSON.stringify({ open, active }))
    tabs.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // Called when files are added, renamed, moved or deleted by anyone.
  function syncTree () {
    const nodes = readTree(doc)
    for (const [id, v] of views) {
      if (nodes.has(id)) {
        const language = languageFor(nodes.get(id).name)
        if (v.model.getLanguageId() !== language) monaco.editor.setModelLanguage(v.model, language)
      }
    }
    for (const id of [...open]) if (!nodes.has(id)) close(id)
    for (const [id, v] of views) {
      if (nodes.has(id)) continue
      v.model.dispose()
      v.undo.destroy()
      views.delete(id)
    }
    renderTabs()
    onStatus()
  }

  // ---------- Undo: only this person's edits ----------
  const undo = () => room.canEdit() && views.get(active)?.undo.undo()
  const redo = () => room.canEdit() && views.get(active)?.undo.redo()
  const { CtrlCmd, Shift, Alt } = monaco.KeyMod
  const { KeyCode } = monaco
  editor.addCommand(CtrlCmd | KeyCode.KeyZ, undo)
  editor.addCommand(CtrlCmd | KeyCode.KeyY, redo)
  editor.addCommand(CtrlCmd | Shift | KeyCode.KeyZ, redo)
  editor.addCommand(CtrlCmd | KeyCode.Enter, () => room.actions.run())
  editor.addCommand(CtrlCmd | KeyCode.KeyS, () => room.actions.save())
  editor.addCommand(CtrlCmd | KeyCode.KeyP, () => room.actions.quickOpen())
  editor.addAction({ id: 'coderoom.comment', label: 'Add comment on this line', keybindings: [CtrlCmd | Alt | KeyCode.KeyM], contextMenuGroupId: 'navigation', run: () => room.actions.comment(editor.getPosition().lineNumber) })
  editor.onMouseDown(e => {
    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) room.actions.comment(e.target.position.lineNumber)
  })

  // ---------- Presence ----------
  const publishView = () => {
    const range = editor.getVisibleRanges()[0]
    awareness.setLocalStateField('view', { line: range?.startLineNumber ?? 1, cursor: editor.getPosition()?.lineNumber ?? 1 })
  }
  let viewTimer = null
  const viewSoon = () => { viewTimer ??= setTimeout(() => { viewTimer = null; if (active) publishView() }, 100) }
  editor.onDidScrollChange(viewSoon)
  editor.onDidChangeCursorPosition(() => { viewSoon(); onStatus() })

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
    if (state.file && state.file !== active) show(state.file)
    if (state.file === active && state.view) {
      editor.setScrollTop(editor.getTopForLineNumber(state.view.line))
      const { cursor } = state.view
      const visible = editor.getVisibleRanges()[0]
      if (visible && (cursor < visible.startLineNumber || cursor > visible.endLineNumber)) editor.revealLineInCenter(cursor)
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

  // ---------- Comment markers ----------
  const marks = editor.createDecorationsCollection()
  const lineOf = comment => {
    try {
      const at = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(JSON.parse(comment.anchor)), doc)
      const model = views.get(comment.fileId)?.model
      if (at && model) return model.getPositionAt(at.index).lineNumber
    } catch {}
    return comment.line
  }
  function refreshDecorations () {
    const lines = new Map()
    for (const c of room.comments) {
      if (c.fileId !== active || c.resolved || c.parent) continue
      const line = lineOf(c)
      lines.set(line, [...lines.get(line) ?? [], `${c.name}: ${c.text}`])
    }
    marks.set([...lines].map(([line, texts]) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: { isWholeLine: true, className: 'comment-line', glyphMarginClassName: 'comment-glyph', glyphMarginHoverMessage: texts.map(value => ({ value: value.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, '\\$&') })), stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
    })))
  }

  awareness.on('change', () => { paintCursors(); applyFollow() })
  editor.onDidChangeModelContent(e => {
    // Only the person typing has focus, so remote edits do not count as typing.
    if (editor.hasTextFocus() && !e.isFlush) room.actions.typing()
    onStatus()
  })
  const retheme = () => monaco.editor.setTheme(`coderoom-${theme()}`)
  addEventListener('themechange', retheme)

  const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
  if (saved) {
    for (const id of saved.open) if (textOf(doc, id)) open.push(id)
    if (textOf(doc, saved.active)) show(saved.active)
  }
  if (!active) {
    const first = [...readTree(doc).values()].filter(n => n.type === 'file').sort((a, b) => Number(b.name === 'main.js') - Number(a.name === 'main.js') || a.path.localeCompare(b.path))[0]
    if (first) show(first.id)
    else { mount.hidden = true; renderTabs() }
  } else blank.hidden = true

  return {
    monaco,
    editor,
    show,
    syncTree,
    follow,
    undo,
    redo,
    refreshDecorations,
    lineOf,
    active: () => active,
    following: () => following,
    applyRole () { editor.updateOptions({ readOnly: !room.canEdit() }) },
    anchorFor (line) {
      const model = editor.getModel()
      return JSON.stringify(Y.createRelativePositionFromTypeIndex(textOf(doc, active), model.getOffsetAt({ lineNumber: line, column: 1 })))
    },
    reveal (id, line) {
      stopFollow()
      show(id)
      editor.revealLineInCenter(line)
      editor.setPosition({ lineNumber: line, column: 1 })
      editor.focus()
    },
    format: () => editor.getAction('editor.action.formatDocument').run(),
    find: replace => { editor.focus(); editor.getAction(replace ? 'editor.action.startFindReplaceAction' : 'actions.find').run() },
    palette: () => { editor.focus(); editor.getAction('editor.action.quickCommand').run() },
    destroy () {
      removeEventListener('themechange', retheme)
      clearTimeout(viewTimer)
      unbind()
      editor.dispose()
      for (const v of views.values()) { v.model.dispose(); v.undo.destroy() }
      styles.remove()
    },
  }
}
