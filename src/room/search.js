// Search across every file in the project, with replace. Replacements are edits to the shared text,
// applied from the end of each file backwards so earlier matches keep their positions.
import { readTree, textOf } from '../../shared/tree.js'
import { button, empty, h, icon, toast } from '../ui.js'

export function searchView (room, host) {
  const query = h('input', { placeholder: 'Search', 'aria-label': 'Search in all files', spellcheck: 'false' })
  const replace = h('input', { placeholder: 'Replace', 'aria-label': 'Replace with', spellcheck: 'false', class: 'writes' })
  const flags = { case: false, word: false, regex: false }
  const toggle = (key, label, text) => {
    const el = h('button.toggle', { type: 'button', 'aria-pressed': 'false', title: label, 'aria-label': label, onclick: () => { flags[key] = !flags[key]; el.setAttribute('aria-pressed', String(flags[key])); draw() } }, text)
    return el
  }
  const summary = h('p.muted.search-summary', { role: 'status' })
  const results = h('ul.results')
  const replaceAll = button('Replace all', { class: 'small writes', icon: 'Replace', onclick: () => apply() })
  host.append(h('div.panel-head', null, h('h2', null, 'Search')),
    h('div.search-form', null,
      h('div.input-row', null, query, toggle('case', 'Match case', 'Aa'), toggle('word', 'Whole word', 'ab'), toggle('regex', 'Regular expression', '.*')),
      h('div.input-row.writes', null, replace, replaceAll),
      summary),
    h('div.panel-scroll.flush', null, results))

  function pattern () {
    if (!query.value) return null
    let source = flags.regex ? query.value : query.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (flags.word) source = `\\b(?:${source})\\b`
    try { return new RegExp(source, flags.case ? 'g' : 'gi') } catch { return undefined }
  }

  function find () {
    const re = pattern()
    if (!re) return { re, files: [] }
    const files = []
    for (const node of [...readTree(room.doc).values()].sort((a, b) => a.path.localeCompare(b.path))) {
      if (node.type !== 'file') continue
      const text = textOf(room.doc, node.id)?.toString() ?? ''
      const matches = []
      for (const m of text.matchAll(re)) {
        if (!m[0].length) break // an empty match would loop forever
        const before = text.slice(0, m.index)
        const line = before.split('\n').length
        const start = before.lastIndexOf('\n') + 1
        const end = text.indexOf('\n', m.index)
        matches.push({ index: m.index, length: m[0].length, line, col: m.index - start + 1, text: text.slice(start, end < 0 ? undefined : end) })
        if (matches.length >= 500) break
      }
      if (matches.length) files.push({ node, matches })
    }
    return { re, files }
  }

  function draw () {
    const { re, files } = find()
    replaceAll.disabled = !files.length
    if (re === undefined) { summary.textContent = 'That regular expression is not valid.'; return results.replaceChildren() }
    if (!re) { summary.textContent = ''; return results.replaceChildren(h('li.none', null, empty('Search', 'Search the project', 'Matches in every file appear here.'))) }
    const total = files.reduce((n, f) => n + f.matches.length, 0)
    summary.textContent = total ? `${total} ${total === 1 ? 'result' : 'results'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}` : 'No results'
    results.replaceChildren(...files.map(({ node, matches }) => h('li', null,
      h('div.result-file', null, icon('File', 14), h('span', null, node.path), h('span.count', null, String(matches.length))),
      h('ul', null, matches.slice(0, 100).map(m => {
        const from = Math.max(0, m.col - 1 - 30)
        const line = m.text.slice(from, m.col - 1 + m.length + 60)
        const at = m.col - 1 - from
        return h('li', null, h('button.result', { type: 'button', title: `${node.path}:${m.line}`, onclick: () => { room.editor.reveal(node.id, m.line, m.col, m.length); room.actions.closeDrawers() } },
          h('span.ln', null, String(m.line)),
          h('span.code', null, line.slice(0, at).trimStart(), h('mark', null, line.slice(at, at + m.length)), line.slice(at + m.length))))
      })))))
  }

  function apply () {
    const { re, files } = find()
    if (!re || !files.length || !room.canEdit()) return
    room.doc.transact(() => {
      for (const { node, matches } of files) {
        const text = textOf(room.doc, node.id)
        const source = text.toString()
        for (const m of [...matches].reverse()) {
          // With a regular expression, $1 and friends refer to the match's groups.
          const replacement = flags.regex ? source.slice(m.index, m.index + m.length).replace(new RegExp(re.source, re.flags.replace('g', '')), replace.value) : replace.value
          text.delete(m.index, m.length)
          text.insert(m.index, replacement)
        }
      }
    })
    const count = files.reduce((n, f) => n + f.matches.length, 0)
    toast(`Replaced ${count} ${count === 1 ? 'match' : 'matches'}.`)
    draw()
  }

  let timer = 0
  query.oninput = () => { clearTimeout(timer); timer = setTimeout(draw, 150) }
  query.onkeydown = e => { if (e.key === 'Enter') draw() }
  draw()
  return {
    focus (text) {
      if (text) query.value = text
      query.focus()
      query.select()
      draw()
    },
    refresh: () => { if (query.value) { clearTimeout(timer); timer = setTimeout(draw, 300) } },
  }
}
