// The AI assistant panel and inline completions. Conversations are personal: others in the room do not see them.
// Suggested code is applied as an ordinary edit by this person, so it syncs to everyone and Ctrl+Z undoes it.
import { button, h, icon, modal, toast } from '../ui.js'

const CODE = /```(\w*)\n([\s\S]*?)```/g

// Markdown, minimally: fenced code blocks and paragraphs with `inline code`. Text only, never HTML.
function render (text, actions) {
  const out = []
  let last = 0
  for (const m of text.matchAll(CODE)) {
    out.push(...paragraphs(text.slice(last, m.index)))
    const code = m[2].replace(/\n$/, '')
    out.push(h('div.ai-code', null, h('pre', null, h('code', null, code)), actions && h('div.row', null, actions(code))))
    last = m.index + m[0].length
  }
  out.push(...paragraphs(text.slice(last)))
  return out
}
const paragraphs = text => text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean).map(p =>
  h('p', null, p.split(/(`[^`]+`)/).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 2 ? h('code', null, part.slice(1, -1)) : part.replace(/^[_*]|[_*]$/g, ''))))

export function aiPanel (room, host) {
  const messages = [] // {role, text, pending, error}
  const log = h('ol.ai-log', { 'aria-live': 'polite', 'aria-label': 'Assistant conversation' })
  const mode = h('span.badge')
  const input = h('textarea', { rows: 3, placeholder: 'Ask about the code (Enter to send, Shift+Enter for a new line)', 'aria-label': 'Ask the assistant', onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } } })
  const withFile = h('input', { type: 'checkbox', checked: true })
  host.append(
    h('div.ai-head', null, mode, h('div.spacer'), button('Clear conversation', { icon: 'Eraser', iconOnly: true, kind: 'ghost', onclick: () => { messages.length = 0; draw() } }), button('AI settings', { icon: 'Settings', iconOnly: true, kind: 'ghost', onclick: () => room.actions.settings('ai') })),
    log,
    h('form.ai-composer', { onsubmit: e => { e.preventDefault(); send() } },
      input,
      h('div.row.between', null, h('label.check.small', null, withFile, h('span', null, 'Include the open file')), h('button.btn.primary.small', { type: 'submit' }, icon('SendHorizontal'), h('span', null, 'Send')))))

  const settings = () => room.user.settings.ai ?? {}
  const live = () => settings().provider === 'anthropic' && settings().hasKey
  const paintMode = () => {
    mode.textContent = live() ? settings().model : 'Stub mode'
    mode.title = live() ? 'Answers come from Claude using your key.' : 'No AI provider is set, so answers are generated locally. Add a key in Settings.'
    mode.classList.toggle('warn', !live())
  }

  const context = () => {
    const id = room.editor.active()
    const node = id && room.tree().get(id)
    if (!node) return {}
    return { file: node.path, language: room.editor.model(id)?.getLanguageId() ?? 'plaintext', code: room.editor.model(id)?.getValue() ?? '' }
  }

  function codeActions (code) {
    const id = room.editor.active()
    return [
      room.canEdit() && id && button('Review and apply', { icon: 'GitCompare', class: 'small', onclick: () => review(id, code) }),
      room.canEdit() && id && button('Insert at cursor', { icon: 'TextCursorInput', class: 'small', kind: 'ghost', onclick: () => {
        const editor = room.editor.editor
        editor.executeEdits('ai', [{ range: editor.getSelection(), text: code, forceMoveMarkers: true }])
        editor.focus()
      } }),
      button('Copy', { icon: 'Copy', class: 'small', kind: 'ghost', onclick: () => navigator.clipboard?.writeText(code).then(() => toast('Copied.'), () => toast('Copying needs a secure page.', 'err')) }),
    ]
  }

  // Shows the suggestion against the file as it is now; applying it is one undoable edit.
  function review (id, code) {
    const { monaco } = room.editor
    const model = room.editor.model(id)
    if (!model) return
    const box = h('div.diff')
    let diff, a, b, close
    const apply = h('button.btn.primary', { type: 'button', onclick: () => {
      const next = b.getValue()
      close()
      if (room.editor.applyText(id, next)) toast('Applied. Ctrl+Z undoes it.')
    } }, 'Apply to file')
    close = modal('Review suggested change', [h('p.muted', null, 'Left: the file now. Right: the suggestion, which you can edit before applying.'), box, h('div.row.end', null, button('Cancel', { onclick: () => close() }), apply)], { wide: true, onClose: () => { diff.dispose(); a.dispose(); b.dispose() } })
    diff = monaco.editor.createDiffEditor(box, { automaticLayout: true, renderSideBySide: innerWidth > 720, minimap: { enabled: false }, fontSize: 13, originalEditable: false, scrollBeyondLastLine: false })
    a = monaco.editor.createModel(model.getValue(), model.getLanguageId())
    b = monaco.editor.createModel(code.endsWith('\n') || !model.getValue().endsWith('\n') ? code : code + '\n', model.getLanguageId())
    diff.setModel({ original: a, modified: b })
  }

  function draw () {
    paintMode()
    log.replaceChildren(...messages.length
      ? messages.map(m => h(`li.${m.role}${m.error ? '.error' : ''}`, null,
        h('p.meta', null, m.role === 'user' ? 'You' : 'Assistant'),
        m.pending ? h('p.muted.row', null, h('span.spinner'), h('span', null, 'Thinking')) : render(m.text, m.role === 'assistant' && !m.error ? codeActions : null)))
      : [h('li.none', null, h('div.state', null, icon('Bot', 20), h('h3', null, 'Ask about your code'), h('p', null, 'Explain a function, find a bug, or ask for a change. Right-click code for Explain and Fix.')))])
    log.scrollTop = log.scrollHeight
  }

  async function ask (request, shown) {
    messages.push({ role: 'user', text: shown }, { role: 'assistant', text: '', pending: true })
    room.actions.showPanel('ai')
    draw()
    const answer = messages.at(-1)
    try {
      const reply = await room.request({ t: 'ai', ...request })
      Object.assign(answer, { text: reply.text || '(no answer)', pending: false })
    } catch (error) {
      Object.assign(answer, { text: error.message, pending: false, error: true })
    }
    draw()
  }

  function send () {
    const text = input.value.trim()
    if (!text) return
    input.value = ''
    const history = [...messages.filter(m => !m.pending && !m.error), { role: 'user', text }].map(m => ({ role: m.role, text: m.text }))
    ask({ mode: 'chat', messages: history, ...(withFile.checked ? context() : {}) }, text)
  }

  // ---------- Inline completions ----------
  const { monaco } = room.editor
  let seq = 0
  const provider = monaco.languages.registerInlineCompletionsProvider({ pattern: '**' }, {
    async provideInlineCompletions (model, position, _context, token) {
      if (settings().completions === false || !room.canEdit()) return { items: [] }
      const id = ++seq
      await new Promise(resolve => setTimeout(resolve, live() ? 500 : 150)) // wait for a pause in typing
      if (token.isCancellationRequested || id !== seq) return { items: [] }
      const prefix = model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column })
      const suffix = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: model.getLineCount(), endColumn: model.getLineMaxColumn(model.getLineCount()) })
      const fileId = room.editor.fileOf(room.editor.editors().find(e => e.getModel() === model))
      try {
        const { text } = await room.request({ t: 'ai', mode: 'complete', file: room.tree().get(fileId)?.path ?? 'file', prefix, suffix }, { quiet: true })
        if (!text || token.isCancellationRequested) return { items: [] }
        return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] }
      } catch { return { items: [] } }
    },
    freeInlineCompletions () {},
    disposeInlineCompletions () {},
  })

  draw()
  return {
    refresh: draw,
    explain () {
      const ctx = context()
      if (!ctx.file) return toast('Open a file first.')
      const selection = room.editor.selection()
      ask({ mode: 'explain', ...ctx, selection }, selection ? 'Explain the selected code.' : `Explain ${ctx.file}.`)
    },
    fix (problems) {
      const ctx = context()
      if (!ctx.file) return toast('Open a file first.')
      ask({ mode: 'fix', ...ctx, problems: problems ?? room.problemsFor(room.editor.active()) }, `Fix the problems in ${ctx.file}.`)
    },
    destroy: () => provider.dispose(),
  }
}
