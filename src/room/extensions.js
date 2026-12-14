// Extensions: small features that plug into the room through one API, and can be turned on and off per person.
// Each one is {id, name, description, default, activate(api) -> deactivate}. They are built in: running code
// from strangers inside a shared editor would be unsafe, so new ones are added here, in the source.
import { api as http, button, h, icon, toast } from '../ui.js'

const builtins = [
  {
    id: 'coderoom.snippets',
    name: 'Language snippets',
    description: 'Completions for common Python, C++ and Java code: main, for loops, print statements.',
    default: true,
    activate ({ monaco }) {
      const snippets = {
        python: [['for', 'for ${1:i} in range(${2:n}):\n\t$0'], ['def', 'def ${1:name}(${2:args}):\n\t$0'], ['main', 'if __name__ == "__main__":\n\t$0']],
        cpp: [['main', '#include <iostream>\n\nint main() {\n\t$0\n\treturn 0;\n}'], ['for', 'for (int ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}'], ['cout', 'std::cout << $0 << std::endl;']],
        java: [['main', 'public static void main(String[] args) {\n\t$0\n}'], ['for', 'for (int ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}'], ['sout', 'System.out.println($0);']],
      }
      const disposables = Object.entries(snippets).map(([language, list]) => monaco.languages.registerCompletionItemProvider(language, {
        provideCompletionItems (model, position) {
          const word = model.getWordUntilPosition(position)
          const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
          return { suggestions: list.map(([label, insertText]) => ({ label, insertText, range, detail: 'Snippet', kind: monaco.languages.CompletionItemKind.Snippet, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet })) }
        },
      }))
      return () => disposables.forEach(d => d.dispose())
    },
  },
  {
    id: 'coderoom.brackets',
    name: 'Bracket pair colours',
    description: 'Gives matching brackets the same colour and draws guides between them.',
    default: true,
    activate: ({ onEditor }) => onEditor(
      e => e.updateOptions({ bracketPairColorization: { enabled: true }, guides: { bracketPairs: 'active' } }),
      e => e.updateOptions({ bracketPairColorization: { enabled: false }, guides: { bracketPairs: false } })),
  },
  {
    id: 'coderoom.todo',
    name: 'TODO highlighter',
    description: 'Highlights TODO, FIXME and HACK notes in comments so they are hard to miss.',
    default: true,
    activate ({ decorate, monaco }) {
      decorate('todo', (_id, model) => model.findMatches('\\b(TODO|FIXME|HACK)\\b', false, true, true, null, false)
        .map(m => ({ range: m.range, options: { inlineClassName: 'todo-mark', hoverMessage: { value: 'Marked for later' }, overviewRuler: { color: '#e0b341', position: monaco.editor.OverviewRulerLane.Right } } })))
      return () => decorate('todo', null)
    },
  },
  {
    id: 'coderoom.wordcount',
    name: 'Word count',
    description: 'Shows the number of lines and words in the open file, or in the selection, in the status bar.',
    default: false,
    activate ({ statusItem, onEditor, room }) {
      const item = statusItem()
      const update = () => {
        const editor = room.editor.editor
        const model = editor.getModel()
        if (!model) return (item.textContent = '')
        const selection = editor.getSelection()
        const text = selection && !selection.isEmpty() ? model.getValueInRange(selection) : model.getValue()
        const words = (text.match(/\S+/g) ?? []).length
        item.textContent = `${selection && !selection.isEmpty() ? 'Selected: ' : ''}${text.split('\n').length} lines, ${words} words`
      }
      const listeners = new Map()
      const off = onEditor(e => listeners.set(e, [e.onDidChangeCursorSelection(update), e.onDidChangeModel(update), e.onDidChangeModelContent(update)]), e => listeners.get(e)?.forEach(d => d.dispose()))
      update()
      return () => { off(); item.remove() }
    },
  },
  {
    id: 'coderoom.formatOnSave',
    name: 'Format on save',
    description: 'Formats the open file when you save a version with Ctrl+S.',
    default: false,
    activate: ({ commands, room }) => commands.register('history.save', 'Save a version', async () => {
      await room.editor.format()
      room.actions.save()
    }, { key: 'Ctrl+S', category: 'History' }),
  },
  {
    id: 'coderoom.preview',
    name: 'Live preview',
    description: 'Shows the project’s web page (HTML, CSS and JavaScript) in a panel that refreshes as anyone edits.',
    default: true,
    activate ({ room, sidePanel, commands, onDocChange }) {
      const panel = sidePanel('preview', 'Globe', 'Preview')
      const select = h('select', { 'aria-label': 'Page to preview', onchange: () => load() })
      const frame = h('iframe', { title: 'Live preview', sandbox: 'allow-scripts allow-forms allow-modals' })
      const blank = h('div.state', null, icon('Globe', 20), h('h3', null, 'No web page yet'), h('p', null, 'Add an index.html file and it shows here, updating as people type.'))
      const external = button('Open in a new tab', { icon: 'ExternalLink', iconOnly: true, kind: 'ghost', onclick: () => open(frame.src, '_blank', 'noopener') })
      panel.append(h('div.ai-head', null, select, button('Reload preview', { icon: 'RotateCw', iconOnly: true, kind: 'ghost', onclick: () => load() }), external), blank, frame)
      let token = null
      let tokenAt = 0
      const pages = () => [...room.tree().values()].filter(n => n.type === 'file' && /\.html?$/.test(n.name)).map(n => n.path).sort((a, b) => (b === 'index.html') - (a === 'index.html') || a.localeCompare(b))
      async function load () {
        const all = pages()
        const keep = select.value
        select.replaceChildren(...all.map(p => h('option', { value: p }, p)))
        select.value = all.includes(keep) ? keep : all[0] ?? ''
        blank.hidden = !!all.length
        frame.hidden = external.hidden = !all.length
        if (!all.length || panel.closest('[hidden]')) return
        try {
          if (!token || Date.now() - tokenAt > 45 * 60000) { token = (await http('POST', `rooms/${room.id}/preview`)).token; tokenAt = Date.now() }
          // The page lives at /preview/<token>/<path>, so its relative links to CSS and scripts work.
          frame.src = `/preview/${token}/${select.value.split('/').map(encodeURIComponent).join('/')}?v=${Date.now()}`
        } catch (error) { toast(error.message, 'err') }
      }
      let timer = 0
      const offDoc = onDocChange(() => { clearTimeout(timer); timer = setTimeout(load, 700) })
      const offCommand = commands.register('preview.open', 'Open live preview', () => { room.actions.showPanel('preview'); load() }, { category: 'View' })
      panel.onshow = load
      load()
      return () => { clearTimeout(timer); offDoc(); offCommand(); panel.remove() }
    },
  },
]

export function createExtensions (room, hooks) {
  const active = new Map() // id -> deactivate
  const enabled = ext => room.user.settings.extensions?.[ext.id] ?? ext.default

  const apiFor = ext => ({
    room,
    monaco: room.editor.monaco,
    commands: { register: (id, title, run, opts) => room.commands.register(id, title, run, { category: ext.name, ...opts }) },
    decorate: (name, fn) => room.editor.decorate(`${ext.id}:${name}`, fn),
    onEditor: (add, remove) => room.editor.onEditor(add, remove),
    statusItem: hooks.statusItem,
    sidePanel: hooks.sidePanel,
    onDocChange: hooks.onDocChange,
  })

  function start (ext) {
    if (active.has(ext.id)) return
    try {
      const off = ext.activate(apiFor(ext))
      active.set(ext.id, typeof off === 'function' ? off : () => {})
    } catch (error) {
      console.error(error)
      toast(`The ${ext.name} extension failed to start.`, 'err')
    }
  }
  const stop = ext => { active.get(ext.id)?.(); active.delete(ext.id) }

  async function setEnabled (ext, on) {
    on ? start(ext) : stop(ext)
    const extensions = { ...room.user.settings.extensions, [ext.id]: on }
    room.user.settings.extensions = extensions
    try { room.user.settings = (await http('PATCH', 'me', { settings: { extensions } })).user.settings } catch (error) { toast(error.message, 'err') }
  }

  for (const ext of builtins) if (enabled(ext)) start(ext)

  // The Extensions view.
  function view (host) {
    const search = h('input', { placeholder: 'Search extensions', 'aria-label': 'Search extensions' })
    const list = h('ul.extensions')
    const draw = () => {
      const q = search.value.toLowerCase()
      list.replaceChildren(...builtins.filter(e => `${e.name} ${e.description}`.toLowerCase().includes(q)).map(ext => {
        const on = active.has(ext.id)
        return h('li', null,
          h('div.ext-icon', { 'aria-hidden': 'true' }, icon('Puzzle', 20)),
          h('div.ext-body', null,
            h('div.row.between', null, h('strong', null, ext.name), h('span.badge', null, on ? 'Enabled' : 'Disabled')),
            h('p.muted', null, ext.description),
            h('div.row.between', null, h('span.muted.small', null, 'Built in'),
              h(`button.btn.small${on ? '' : '.primary'}`, { type: 'button', 'aria-label': `${on ? 'Disable' : 'Enable'} ${ext.name}`, onclick: async () => { await setEnabled(ext, !on); draw() } }, on ? 'Disable' : 'Enable'))))
      }))
    }
    search.oninput = draw
    host.append(h('div.panel-head', null, h('h2', null, 'Extensions')), h('div.search-form', null, search), h('div.panel-scroll', null, list))
    draw()
    return { refresh: draw }
  }

  return { view, list: () => builtins.map(e => ({ id: e.id, name: e.name, enabled: active.has(e.id) })), destroy: () => [...active.values()].forEach(off => off()) }
}
