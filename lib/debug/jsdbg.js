// CodeRoom's JavaScript debugger. Starts the program with the inspector on the container's own loopback,
// drives it over the Chrome DevTools Protocol, reports pauses as marked lines on stderr,
// and reads commands from .coderoom/cmd-<n> files.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath } = require('node:url')

const ROOT = process.cwd()
const HOME = path.join(ROOT, '.coderoom')
const target = path.resolve(process.argv[2])
const emit = event => process.stderr.write('\x1eDBG ' + JSON.stringify(event) + '\n')
const HIDDEN = new Set(['exports', 'require', 'module', '__filename', '__dirname'])

let breaks = JSON.parse(process.env.CR_BREAKPOINTS || '{}')
let ws = null
let ids = 0
let started = false
let reported = false // a pause was shown, so the next resume is worth telling
let breakpointIds = []
const pending = new Map()
const scripts = new Map() // scriptId -> url; pause events leave the frame url empty
const call = (method, params = {}) => new Promise(resolve => {
  const id = ++ids
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})

const fileOf = url => {
  if (!url) return null
  const file = url.startsWith('file:') ? fileURLToPath(url) : url
  return path.isAbsolute(file) && file.startsWith(ROOT) && !file.startsWith(HOME) ? path.relative(ROOT, file).split(path.sep).join('/') : null
}
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

async function setBreakpoints () {
  for (const id of breakpointIds) await call('Debugger.removeBreakpoint', { breakpointId: id })
  breakpointIds = []
  for (const [file, lines] of Object.entries(breaks)) {
    for (const line of lines) {
      const result = await call('Debugger.setBreakpointByUrl', { lineNumber: line - 1, urlRegex: `(^|[\\\\/])${escape(file)}$` })
      if (result?.breakpointId) breakpointIds.push(result.breakpointId)
    }
  }
}

const show = value => {
  if (!value) return 'undefined'
  if (value.type === 'string') return JSON.stringify(value.value).slice(0, 200)
  if ('value' in value) return String(value.value)
  return (value.description ?? value.type).slice(0, 200)
}

async function paused ({ callFrames, reason }) {
  if (!started) { // the stop on the first line, before any breakpoint
    started = true
    return call('Debugger.resume')
  }
  const urlOf = f => f.url || scripts.get(f.location.scriptId)
  const frames = callFrames.filter(f => fileOf(urlOf(f)))
  if (!frames.length || !fileOf(urlOf(callFrames[0]))) return call('Debugger.stepOut') // inside Node itself
  const variables = []
  for (const scope of frames[0].scopeChain) {
    if (!['local', 'closure', 'block'].includes(scope.type)) continue
    const { result = [] } = await call('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true })
    for (const p of result) {
      if (HIDDEN.has(p.name) || variables.length >= 100 || variables.some(v => v.name === p.name)) continue
      if (p.value?.type === 'function') continue
      variables.push({ name: p.name, value: show(p.value), type: p.value?.className ?? p.value?.type ?? 'undefined' })
    }
  }
  reported = true
  emit({
    event: 'paused',
    reason: reason === 'other' ? 'breakpoint' : reason,
    stack: frames.map(f => ({ file: fileOf(urlOf(f)), line: f.location.lineNumber + 1, name: f.functionName || '(module)' })),
    variables,
  })
}

let count = 0
function poll () {
  const file = path.join(HOME, `cmd-${count}`)
  if (!fs.existsSync(file)) return setTimeout(poll, 30)
  const text = fs.readFileSync(file, 'utf8').trim()
  fs.rmSync(file)
  count++
  const done = () => setTimeout(poll, 0)
  if (text.startsWith('b ')) { breaks = JSON.parse(text.slice(2)); return setBreakpoints().then(done) }
  if (text === 'q') { child.kill('SIGKILL'); return }
  const method = { c: 'Debugger.resume', n: 'Debugger.stepOver', s: 'Debugger.stepInto', o: 'Debugger.stepOut' }[text]
  if (method) call(method).then(done)
  else done()
}

function connect (url) {
  ws = new WebSocket(url)
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.id) { pending.get(msg.id)?.(msg.result); pending.delete(msg.id); return }
    if (msg.method === 'Debugger.scriptParsed') scripts.set(msg.params.scriptId, msg.params.url)
    else if (msg.method === 'Debugger.paused') paused(msg.params)
    else if (msg.method === 'Debugger.resumed' && reported) { reported = false; emit({ event: 'resumed' }) }
    else if (msg.method === 'Runtime.executionContextDestroyed') ws.close() // lets Node exit
  }
  ws.onopen = async () => {
    await call('Runtime.enable')
    await call('Debugger.enable')
    await setBreakpoints()
    await call('Runtime.runIfWaitingForDebugger')
    poll()
  }
}

const child = spawn(process.execPath, ['--inspect-brk=127.0.0.1:0', target], { stdio: ['inherit', 'inherit', 'pipe'] })
let buffer = ''
child.stderr.setEncoding('utf8')
child.stderr.on('data', data => {
  buffer += data
  let at
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).replace(/\r$/, '')
    buffer = buffer.slice(at + 1)
    const url = /ws:\/\/\S+/.exec(line)
    if (url && !ws) connect(url[0])
    else if (!/^(Debugger listening|For help, see|Debugger attached|Waiting for the debugger)/.test(line)) process.stderr.write(line + '\n')
  }
})
child.on('exit', code => {
  if (buffer && !/^Waiting for the debugger/.test(buffer)) process.stderr.write(buffer)
  process.exit(code ?? 1)
})
