// The shared terminal: output of the room's program, and input for it. There is no shell behind it.
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { button, h, icon, theme } from '../ui.js'

const palettes = {
  dark: { background: '#0f1115', foreground: '#e6e8ec', cursor: '#e6e8ec', red: '#f2777a', green: '#4cc38a', brightBlack: '#9aa3b2', blue: '#7ba7f7', selectionBackground: '#2f66d055' },
  light: { background: '#ffffff', foreground: '#15181e', cursor: '#15181e', red: '#b42329', green: '#14734a', brightBlack: '#545c6b', blue: '#2457b8', selectionBackground: '#2457b833' },
}
const colour = { out: '', err: '\x1b[31m', in: '\x1b[34m', info: '\x1b[90m' }
const paint = ({ stream, data }) => `${colour[stream] ?? ''}${data}\x1b[0m`

// host gets the terminal; tools is placed in the bottom panel's header.
export function createRun (room, host, tools) {
  const status = h('span.muted.run-status', { role: 'status' })
  const note = h('span.badge.warn', { hidden: true })
  const stdin = h('textarea', { rows: 3, placeholder: 'Input passed to the program when it starts (optional)', 'aria-label': 'Program input', spellcheck: 'false' })
  const stdinBox = h('div.stdin', { hidden: true }, stdin)
  const screen = h('div.term')
  const runBtn = button('Run', { icon: 'Play', kind: 'primary', class: 'small writes', onclick: () => run() })
  const stopBtn = button('Stop', { icon: 'Square', class: 'small writes', onclick: () => room.send({ t: 'stop' }), hidden: true })

  tools.append(note, status,
    button('Stdin', { icon: 'Keyboard', kind: 'ghost', class: 'small writes', 'aria-expanded': 'false', onclick: e => { stdinBox.hidden = !stdinBox.hidden; e.currentTarget.setAttribute('aria-expanded', String(!stdinBox.hidden)); if (!stdinBox.hidden) stdin.focus() } }),
    button('Clear my screen', { icon: 'Eraser', iconOnly: true, kind: 'ghost', onclick: () => term.clear() }),
    stopBtn, runBtn)
  host.append(stdinBox, screen)

  const term = new Terminal({ convertEol: true, fontFamily: "'JetBrains Mono', Consolas, monospace", fontSize: 13, theme: palettes[theme()], scrollback: 2000, cursorBlink: false })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(screen)
  const resize = new ResizeObserver(() => { if (screen.clientHeight > 20) fit.fit() })
  resize.observe(screen)

  let running = null
  let line = ''
  const rubOut = n => term.write('\b \b'.repeat(n))
  term.onData(data => {
    if (!running || !room.canEdit()) return
    if (data === '\x03') return room.send({ t: 'stop' })
    if (data === '\x04') return room.send({ t: 'eof' })
    for (const c of data.replace(/\r\n?/g, '\n')) {
      if (c === '\n') {
        // Remove the local echo; the server sends the line back to everyone.
        rubOut(line.length)
        room.send({ t: 'stdin', data: line + '\n' })
        line = ''
      } else if (c === '\x7f') {
        if (line) { rubOut(1); line = line.slice(0, -1) }
      } else if (c >= ' ') {
        line += c
        term.write(c)
      }
    }
  })

  function run () {
    if (!room.canEdit() || running) return
    const file = room.editor.active()
    if (!file) return room.actions.toast('Open a file to run it.')
    room.actions.showTerminal()
    // Give the latest keystrokes a moment to reach the server before it reads the file.
    setTimeout(() => room.send({ t: 'run', fileId: file, stdin: stdin.value }), 150)
  }

  const setRunning = value => {
    running = value
    line = ''
    runBtn.disabled = !!value
    stopBtn.hidden = !value
    status.replaceChildren(...value ? [h('span.spinner'), h('span', null, `${value.debug ? 'Debugging' : 'Running'} ${value.file} (${value.by}). Type in the terminal for input, Ctrl+D ends it.`)] : [])
  }

  const retheme = () => { term.options.theme = palettes[theme()] }
  addEventListener('themechange', retheme)

  return {
    run,
    setRunning,
    output: chunk => term.write(paint(chunk)),
    setRunner (runner) {
      note.hidden = runner.mode === 'docker'
      note.replaceChildren(icon('TriangleAlert', 12), runner.mode === 'local' ? 'Not sandboxed' : 'Runner off')
      note.title = runner.mode === 'local' ? 'Programs run directly on the server computer, without a container.' : 'Docker is not running on the server.'
    },
    reset (backlog) {
      term.reset()
      if (!backlog.length) term.write('\x1b[90mOutput from Run appears here for everyone in the room.\x1b[0m\r\n')
      for (const chunk of backlog) term.write(paint(chunk))
    },
    destroy () {
      removeEventListener('themechange', retheme)
      resize.disconnect()
      term.dispose()
    },
  }
}
