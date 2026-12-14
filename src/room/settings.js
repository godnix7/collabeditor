// Settings inside the room: editor preferences apply as you change them; AI provider and key; shortcuts.
import { api, button, h, modal, setTheme, theme, toast } from '../ui.js'

const MODELS = [['claude-opus-5-5', 'Claude Opus 5.5 (most capable)'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (faster)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (fastest)']]

export function openSettings (room, section = 'editor') {
  const s = () => room.user.settings
  const prefs = { fontSize: 14, tabSize: 2, minimap: true, wordWrap: false, lineNumbers: true, pointers: true, ...s() }
  const save = async settings => {
    try {
      room.user.settings = (await api('PATCH', 'me', { settings })).user.settings
      return true
    } catch (error) { toast(error.message, 'err'); return false }
  }
  const change = (key, value) => {
    prefs[key] = value
    if (key === 'theme') setTheme(value)
    else room.editor.applyPrefs({ [key]: value })
    save({ [key]: value })
  }

  const select = (label, value, options, onchange) => h('label.field', null, h('span', null, label),
    h('select', { value: String(value), onchange: e => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: String(v) }, l))))
  const check = (label, key) => h('label.check', null, h('input', { type: 'checkbox', checked: prefs[key] !== false, onchange: e => change(key, e.target.checked) }), h('span', null, label))

  const editor = h('section.settings-section', { 'aria-labelledby': 'set-editor' },
    h('h3', { id: 'set-editor' }, 'Editor'),
    h('div.row.wrap', null,
      select('Theme', theme(), [['dark', 'Dark'], ['light', 'Light']], v => change('theme', v)),
      select('Font size', prefs.fontSize, [12, 13, 14, 16, 18].map(n => [n, `${n} px`]), v => change('fontSize', Number(v))),
      select('Tab size', prefs.tabSize, [2, 4, 8].map(n => [n, `${n} spaces`]), v => change('tabSize', Number(v)))),
    check('Show minimap', 'minimap'), check('Wrap long lines', 'wordWrap'), check('Show line numbers', 'lineNumbers'),
    check('Show other people’s mouse pointers (applies when you reopen the room)', 'pointers'))

  // ---------- AI ----------
  const ai = { provider: 'stub', model: MODELS[0][0], completions: true, ...s().ai }
  const status = h('p.muted.small', { role: 'status' })
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: ai.hasKey ? 'A key is saved. Type to replace it.' : 'sk-ant-...', 'aria-label': 'Anthropic API key' })
  const paint = () => { status.textContent = ai.provider === 'anthropic' ? (s().ai?.hasKey ? 'Using Claude with your saved key. The key stays on the server.' : 'Paste a key to use Claude. Until then the assistant runs in stub mode.') : 'Stub mode: answers are made locally, without a model. Good for trying the feature.' }
  const aiSection = h('section.settings-section', { 'aria-labelledby': 'set-ai' },
    h('h3', { id: 'set-ai' }, 'AI assistant'),
    h('div.row.wrap', null,
      select('Provider', ai.provider, [['stub', 'Stub (no key needed)'], ['anthropic', 'Anthropic Claude']], async v => { ai.provider = v; await save({ ai: { provider: v } }); paint(); room.ai.refresh() }),
      select('Model', ai.model, MODELS, v => { ai.model = v; save({ ai: { model: v } }).then(() => room.ai.refresh()) })),
    h('form.input-row', { onsubmit: async e => {
      e.preventDefault()
      if (!key.value.trim()) return
      if (await save({ ai: { key: key.value.trim(), provider: 'anthropic' } })) {
        ai.provider = 'anthropic'
        key.value = ''
        key.placeholder = 'A key is saved. Type to replace it.'
        toast('Key saved.')
        paint()
        room.ai.refresh()
      }
    } }, h('label.field', null, h('span', null, 'API key'), key), h('button.btn', { type: 'submit' }, 'Save key'),
    button('Remove key', { kind: 'ghost', onclick: async () => { if (await save({ ai: { key: null } })) { toast('Key removed.'); key.placeholder = 'sk-ant-...'; paint(); room.ai.refresh() } } })),
    h('label.check', null, h('input', { type: 'checkbox', checked: ai.completions !== false, onchange: e => save({ ai: { completions: e.target.checked } }) }), h('span', null, 'Inline completions while typing (Tab accepts)')),
    status,
    h('p.muted.small', null, 'Get a key from the Claude Console (console.anthropic.com). Requests use your key and are billed to your account.'))
  paint()

  const more = h('section.settings-section', null,
    h('h3', null, 'Keyboard and extensions'),
    h('div.row.wrap', null,
      button('Keyboard shortcuts', { icon: 'Keyboard', onclick: () => { close(); room.commands.keybindings() } }),
      button('Extensions', { icon: 'Puzzle', onclick: () => { close(); room.actions.showView('extensions') } })))

  const close = modal('Settings', [editor, aiSection, more], { wide: false })
  if (section === 'ai') aiSection.scrollIntoView()
}
