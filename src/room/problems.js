// Problems: compiler and syntax errors from the sandbox checker (shared by the room), plus Monaco's own
// diagnostics for JavaScript, TypeScript, JSON, CSS and HTML. The checker runs on the file someone is editing,
// shortly after they stop typing.
import { button, empty, h, icon } from '../ui.js'

const RUNNABLE = /\.(js|cjs|mjs|py|cpp|cc|cxx|java)$/

export function problemsPanel (room, host, onCount) {
  const server = new Map() // file id -> [{line, col, severity, message}]
  const list = h('div.panel-scroll.flush')
  host.append(list)
  const { monaco } = room.editor

  // Server results become editor markers too, so they underline the code.
  function mark (fileId) {
    const model = room.editor.model(fileId)
    if (!model) return
    monaco.editor.setModelMarkers(model, 'checker', (server.get(fileId) ?? []).map(p => ({
      startLineNumber: p.line, startColumn: p.col, endLineNumber: p.line, endColumn: model.getLineMaxColumn(Math.min(p.line, model.getLineCount())),
      message: p.message, severity: p.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error, source: 'checker',
    })))
  }

  // Every problem by file: the checker's, and the editor's for files that are open.
  function collect () {
    const tree = room.tree()
    const byFile = new Map()
    for (const [id, items] of server) if (tree.has(id) && items.length) byFile.set(id, items.map(p => ({ ...p, source: 'checker' })))
    for (const m of monaco.editor.getModelMarkers({})) {
      // Hints (unused or deprecated names) stay as editor styling, as in VS Code; they are not problems.
      if (m.owner === 'checker' || m.severity < monaco.MarkerSeverity.Info) continue
      const id = m.resource.path.split('/')[1]
      if (!tree.has(id)) continue
      if (!byFile.has(id)) byFile.set(id, [])
      byFile.get(id).push({ line: m.startLineNumber, col: m.startColumn, severity: m.severity >= 8 ? 'error' : m.severity >= 4 ? 'warning' : 'info', message: m.message, source: m.source || m.owner })
    }
    return byFile
  }

  function draw () {
    const tree = room.tree()
    const byFile = collect()
    let errors = 0
    let warnings = 0
    const groups = [...byFile].sort(([a], [b]) => tree.get(a).path.localeCompare(tree.get(b).path)).map(([id, items]) => {
      items.sort((a, b) => a.line - b.line || a.col - b.col)
      errors += items.filter(p => p.severity === 'error').length
      warnings += items.filter(p => p.severity === 'warning').length
      return h('li', null,
        h('div.result-file', null, icon('File', 14), h('span', null, tree.get(id).path), h('span.count', null, String(items.length)),
          room.canEdit() && button(`Fix ${tree.get(id).name} with AI`, { icon: 'Wand2', iconOnly: true, kind: 'ghost', onclick: () => { room.editor.show(id); room.ai.fix(items) } })),
        h('ul', null, items.map(p => h('li', null, h('button.result', { type: 'button', onclick: () => room.editor.reveal(id, p.line, p.col) },
          icon(p.severity === 'error' ? 'CircleX' : p.severity === 'warning' ? 'TriangleAlert' : 'Info', 14),
          h('span.code.msg', null, p.message), h('span.muted', null, `${p.source} [${p.line}, ${p.col}]`))))))
    })
    list.replaceChildren(groups.length ? h('ul.results', null, groups) : empty('CircleCheck', 'No problems', 'Syntax and compiler errors in the project appear here as you type.'))
    onCount(errors, warnings)
  }

  let markersTimer = 0
  const markersChanged = monaco.editor.onDidChangeMarkers(() => { clearTimeout(markersTimer); markersTimer = setTimeout(draw, 200) })

  // Checks the file this person is editing once they pause.
  let lintTimer = 0
  const editedFile = id => {
    const node = room.tree().get(id)
    if (!node || !RUNNABLE.test(node.name) || !room.canEdit()) return
    clearTimeout(lintTimer)
    lintTimer = setTimeout(() => room.send({ t: 'lint', fileId: id }, { quiet: true }), 1200)
  }

  draw()
  return {
    set (fileId, items) { server.set(fileId, items); mark(fileId); draw() },
    load (all) { server.clear(); for (const [id, items] of Object.entries(all ?? {})) { server.set(id, items); mark(id) } draw() },
    opened (id) { mark(id); if (!server.has(id)) editedFile(id) },
    edited: editedFile,
    forFile: id => collect().get(id) ?? [],
    refresh: draw,
    destroy () { markersChanged.dispose(); clearTimeout(lintTimer); clearTimeout(markersTimer) },
  }
}
