// Run and debug: shared breakpoints (stored in the document, anchored to characters so they move with edits),
// debugger controls, variables and call stack. Everyone in the room sees the same paused line.
import { newId, textOf } from '../../shared/tree.js'
import { button, empty, h, icon, toast } from '../ui.js'

export function debugView (room, host) {
  const points = room.doc.getMap('breakpoints') // id -> {file, anchor}
  const controls = h('div.debug-controls', { role: 'toolbar', 'aria-label': 'Debugger' })
  const stateLine = h('p.debug-state', { role: 'status' })
  const variables = h('div')
  const stack = h('div')
  const list = h('div')
  host.append(h('div.panel-head', null, h('h2', null, 'Run and debug')), h('div.panel-scroll', null, controls, stateLine,
    h('section.dbg-section', null, h('h3', null, 'Variables'), variables),
    h('section.dbg-section', null, h('h3', null, 'Call stack'), stack),
    h('section.dbg-section', null, h('div.section-head', null, h('h3', null, 'Breakpoints'), button('Remove all breakpoints', { icon: 'Trash2', iconOnly: true, kind: 'ghost', class: 'writes', onclick: () => room.doc.transact(() => [...points.keys()].forEach(k => points.delete(k))) })), list)))

  let state = null // null, {event: 'running'} or a pause {stack, variables, reason}
  let running = null

  // {path: [lines]} for the debugger, and per file for the editor.
  function lines () {
    const tree = room.tree()
    const byFile = new Map()
    for (const [id, bp] of points) {
      const node = tree.get(bp.file)
      if (!node || !textOf(room.doc, bp.file)) continue
      const line = room.editor.lineOf(bp.file, bp.anchor, bp.line)
      if (!byFile.has(bp.file)) byFile.set(bp.file, new Map())
      byFile.get(bp.file).set(line, id)
    }
    return byFile
  }
  const forDebugger = () => Object.fromEntries([...lines()].map(([file, map]) => [room.tree().get(file).path, [...map.keys()].sort((a, b) => a - b)]))

  function toggle (fileId, line) {
    if (!room.canEdit() || !fileId) return
    const existing = lines().get(fileId)?.get(line)
    if (existing) points.delete(existing)
    else points.set(newId(), { file: fileId, anchor: room.editor.anchorFor(fileId, line), line })
  }

  const pausedAt = () => state?.stack?.[0] && { node: [...room.tree().values()].find(n => n.path === state.stack[0].file), line: state.stack[0].line }

  room.editor.decorate('debug', fileId => {
    const out = []
    for (const line of lines().get(fileId)?.keys() ?? []) out.push({ range: new room.editor.monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'bp-glyph', glyphMarginHoverMessage: { value: 'Breakpoint. Click to remove.' }, stickiness: 1 } })
    const at = pausedAt()
    if (at?.node?.id === fileId) out.push({ range: new room.editor.monaco.Range(at.line, 1, at.line, 1), options: { isWholeLine: true, className: 'debug-line', glyphMarginClassName: 'debug-arrow', stickiness: 1 } })
    return out
  })

  const send = cmd => room.send({ t: 'dbg', cmd })
  function start () {
    if (running) return state?.event === 'paused' ? send('c') : toast('A program is already running.')
    const id = room.editor.active()
    const node = id && room.tree().get(id)
    if (!node) return toast('Open the file to debug first.')
    if (!/\.(js|cjs|mjs|py)$/.test(node.name)) return toast('The debugger works with JavaScript and Python files. Use Run for C++ and Java.')
    room.actions.showTerminal()
    setTimeout(() => room.send({ t: 'run', fileId: id, debug: true, breakpoints: forDebugger() }), 150)
  }

  function draw () {
    const paused = state?.event === 'paused'
    const can = room.canEdit()
    controls.replaceChildren(...[
      !running ? button('Start debugging', { icon: 'Bug', kind: 'primary', class: 'small writes', title: 'Start debugging (F5)', onclick: start }) : null,
      running?.debug ? [
        button('Continue', { icon: 'Play', iconOnly: true, kind: 'ghost', title: 'Continue (F5)', disabled: !paused || !can, onclick: () => send('c') }),
        button('Step over', { icon: 'Redo', iconOnly: true, kind: 'ghost', title: 'Step over (F10)', disabled: !paused || !can, onclick: () => send('n') }),
        button('Step into', { icon: 'ArrowDownToLine', iconOnly: true, kind: 'ghost', title: 'Step into (F11)', disabled: !paused || !can, onclick: () => send('s') }),
        button('Step out', { icon: 'ArrowUpFromLine', iconOnly: true, kind: 'ghost', title: 'Step out (Shift+F11)', disabled: !paused || !can, onclick: () => send('o') }),
        button('Stop', { icon: 'Square', iconOnly: true, kind: 'ghost', title: 'Stop (Shift+F5)', disabled: !can, onclick: () => send('q') }),
      ] : running ? h('p.muted.small', null, `${running.file} is running.`) : null].flat().filter(Boolean))
    stateLine.textContent = !running ? 'Click in the margin left of a line number to add a breakpoint, then start debugging (F5).'
      : !running.debug ? '' : paused ? `Paused at ${state.stack[0]?.file}:${state.stack[0]?.line} (${state.reason})` : `Running ${running.file}, started by ${running.by}`
    variables.replaceChildren(paused
      ? (state.variables.length ? h('dl.vars', null, state.variables.map(v => [h('dt', { title: v.type }, v.name), h('dd', null, v.value)])) : h('p.muted.small', null, 'No local variables.'))
      : h('p.muted.small', null, 'Shown when the program is paused.'))
    stack.replaceChildren(paused
      ? h('ol.frames', null, state.stack.map(f => h('li', null, h('button.result', { type: 'button', onclick: () => { const node = [...room.tree().values()].find(n => n.path === f.file); if (node) room.editor.reveal(node.id, f.line) } }, h('span.code', null, f.name), h('span.muted', null, `${f.file}:${f.line}`)))))
      : h('p.muted.small', null, '-'))
    const all = [...lines()].flatMap(([file, map]) => [...map].map(([line, id]) => ({ file, line, id })))
    list.replaceChildren(all.length
      ? h('ul.frames', null, all.sort((a, b) => room.tree().get(a.file).path.localeCompare(room.tree().get(b.file).path) || a.line - b.line).map(bp => h('li', null,
        h('button.result', { type: 'button', onclick: () => room.editor.reveal(bp.file, bp.line) }, icon('Circle', 12), h('span.code', null, `${room.tree().get(bp.file).path}:${bp.line}`)),
        can && button(`Remove breakpoint at line ${bp.line}`, { icon: 'X', iconOnly: true, kind: 'ghost', onclick: () => points.delete(bp.id) }))))
      : empty('CircleDot', 'No breakpoints', null))
  }

  // Breakpoints added during a session reach the running debugger too.
  let pushTimer = 0
  points.observe(() => {
    room.editor.refreshDecorations()
    draw()
    if (running?.debug && room.canEdit()) { clearTimeout(pushTimer); pushTimer = setTimeout(() => room.send({ t: 'dbg', cmd: 'b', breakpoints: forDebugger() }), 200) }
  })

  let revealed = null
  draw()
  return {
    toggle,
    start,
    send,
    setRunning (value) { running = value; if (!value) state = null; draw(); room.editor.refreshDecorations() },
    setState (value) {
      state = value
      draw()
      room.editor.refreshDecorations()
      // Bring the paused line into view once per pause, for the person who is looking at the debugger.
      const at = pausedAt()
      const key = at && `${at.node?.id}:${at.line}:${state.stack.length}`
      if (at?.node && key !== revealed && !host.closest('[hidden]')) { revealed = key; room.editor.reveal(at.node.id, at.line) }
    },
    refresh: draw,
    isPaused: () => state?.event === 'paused',
    isDebugging: () => !!running?.debug,
  }
}

