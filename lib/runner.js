// Runs one file of a project. Default: a locked-down Docker container per run.
// UNSAFE_LOCAL_RUNNER=1 runs on this machine instead when Docker is unavailable (no sandbox).
// Modes: "run" (the program), "check" (syntax and compiler errors for the Problems panel),
// "debug" (JavaScript and Python under a small debugger, controlled through numbered command files).
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nameOk, newId } from '../shared/tree.js'

const RUN_S = () => Number(process.env.RUN_TIMEOUT_S) || 30
const DEBUG_S = 300
const COMPILE_S = 30
const MAX_OUTPUT = 100_000
const MAX_INPUT = 64 * 1024
const MARK = '\x1eDBG '
const here = path.dirname(fileURLToPath(import.meta.url))
const harness = {
  javascript: { path: '.coderoom/jsdbg.js', content: fs.readFileSync(path.join(here, 'debug/jsdbg.js'), 'utf8') },
  python: { path: '.coderoom/pydbg.py', content: fs.readFileSync(path.join(here, 'debug/pydbg.py'), 'utf8') },
}

export const images = {
  javascript: 'node:22-slim',
  python: 'python:3.12-slim',
  cpp: 'gcc:14',
  java: 'eclipse-temurin:21-jdk',
}

export function languageOf (file) {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  return { js: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', java: 'java' }[ext] ?? null
}

// Other .cpp files in the same folder without their own main() are linked in.
function cppSources (files, entry) {
  const dir = path.posix.dirname(entry)
  return [entry, ...files.filter(f => f.path !== entry && path.posix.dirname(f.path) === dir &&
    /\.(cpp|cc|cxx)$/.test(f.path) && !/\bmain\s*\(/.test(f.content)).map(f => f.path)]
}

const PY_CHECK = `import sys, ast
p = sys.argv[1]
try:
    ast.parse(open(p, encoding="utf-8").read(), p)
except SyntaxError as e:
    print("%s:%s:%s: error: %s" % (p, e.lineno or 1, e.offset or 1, e.msg))
    sys.exit(1)`

function commands (language, files, entry, out, mode, py) {
  const dir = path.posix.dirname(entry)
  const main = `./${entry}` // never starts with '-'
  if (mode === 'debug') {
    if (!harness[language]) throw new Error('The debugger supports JavaScript and Python files.')
    return { run: language === 'python' ? [py, '-u', `./${harness.python.path}`, main] : ['node', `./${harness.javascript.path}`, main] }
  }
  if (mode === 'check') {
    if (language === 'javascript') return { run: ['node', '--check', main] }
    if (language === 'python') return { run: [py, '-c', PY_CHECK, main] }
    if (language === 'cpp') return { run: ['g++', '-std=c++17', '-fsyntax-only', '-Wall', main] }
    return { run: ['javac', '-J-Xmx128m', '-Xlint:all', '-d', out, '-sourcepath', `./${dir}`, main] }
  }
  if (language === 'javascript') return { run: ['node', main] }
  if (language === 'python') return { run: [py, '-u', main] }
  if (language === 'cpp') return { compile: ['g++', '-std=c++17', '-O1', '-o', `${out}/app`, ...cppSources(files, entry).map(f => `./${f}`)], run: [`${out}/app`] }
  return {
    compile: ['javac', '-J-Xmx128m', '-d', out, '-sourcepath', `./${dir}`, main],
    run: ['java', '-Xmx128m', '-cp', out, path.posix.basename(entry, '.java')],
  }
}

// Paths come from validated names, so they contain no quotes; this check keeps it that way.
function safeFiles (files) {
  const list = files.filter(f => f.type === 'file')
  for (const f of list) if (!f.path.split('/').every(part => nameOk(part.replace(/ \(\d+\)(?=\.|$)/, '')))) throw new Error(`Unsupported file name: ${f.path}`)
  if (list.reduce((n, f) => n + Buffer.byteLength(f.content), 0) > 2 * 1024 * 1024) throw new Error('Project is too large to run (2 MB limit).')
  return list
}

// The shell script reads each file from stdin by exact byte count; what follows is the program's input.
export function containerScript (language, files, entry, runSeconds = RUN_S(), mode = 'run') {
  const q = s => `'${s}'`
  const lines = ['set -e', 'mkdir -p /tmp/w /tmp/out', 'cd /tmp/w']
  for (const f of files) {
    if (f.path.includes('/')) lines.push(`mkdir -p ${q('./' + path.posix.dirname(f.path))}`)
    lines.push(`head -c ${Buffer.byteLength(f.content)} > ${q('./' + f.path)}`)
  }
  const { compile, run } = commands(language, files, entry, '/tmp/out', mode, 'python')
  if (compile) lines.push(`timeout -s KILL ${COMPILE_S} ${compile.map(q).join(' ')}`)
  const buffered = language === 'cpp' && mode === 'run' ? 'stdbuf -oL ' : ''
  lines.push(`exec timeout -s KILL ${runSeconds} ${buffered}${run.map(q).join(' ')}`)
  return lines.join('\n')
}

export function dockerArgs (name, language, script, env = {}) {
  return ['run', '-i', '--rm', '--name', name, '--pull', 'never',
    '--network', 'none', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '--pids-limit', '128',
    '--read-only', '--tmpfs', '/tmp:rw,exec,size=64m', '--user', '65534:65534', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '-e', 'HOME=/tmp', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    images[language], 'sh', '-c', script]
}

const docker = (...args) => new Promise(resolve => execFile('docker', args, { timeout: 15000 }, error => resolve(!error)))

const pulling = new Set()
function pull (image) {
  if (pulling.has(image)) return
  pulling.add(image)
  spawn('docker', ['pull', image], { stdio: 'ignore' }).on('error', () => {}).on('close', () => pulling.delete(image))
}

let cached = { at: 0 }
let checking = null
// Asking Docker can take seconds, so an older answer is served while a fresh one is fetched.
export function runnerStatus () {
  if (Date.now() - cached.at < 20000) return Promise.resolve(cached.value)
  checking ??= check().finally(() => { checking = null })
  return cached.value ? Promise.resolve(cached.value) : checking
}

async function check () {
  let value
  if (await docker('info')) {
    const ready = []
    for (const [language, image] of Object.entries(images)) {
      if (await docker('image', 'inspect', image)) ready.push(language)
      else pull(image)
    }
    value = { mode: 'docker', ready }
  } else if (process.env.UNSAFE_LOCAL_RUNNER === '1') {
    value = { mode: 'local', ready: Object.keys(images) }
  } else value = { mode: 'none', ready: [] }
  cached = { at: Date.now(), value }
  return value
}

// Breakpoints arrive from the browser: {path: [line, ...]}, checked here.
function cleanBreakpoints (breakpoints, list) {
  const out = {}
  for (const [file, lines] of Object.entries(breakpoints ?? {}).slice(0, 50)) {
    if (!list.some(f => f.path === file) || !Array.isArray(lines)) continue
    out[file] = lines.filter(n => Number.isInteger(n) && n > 0 && n < 1e6).slice(0, 200)
  }
  return out
}

// Returns {write, end, stop, command}. onExit is called exactly once with a one-line summary.
export async function startRun ({ files, entry, stdin = '', mode = 'run', breakpoints, onData, onExit, onDebug = () => {} }) {
  const language = languageOf(entry)
  if (!language) throw new Error('Only .js, .py, .cpp and .java files can be run.')
  let list = safeFiles(files)
  if (!list.some(f => f.path === entry)) throw new Error('File not found.')
  if (mode === 'debug' && !harness[language]) throw new Error('The debugger supports JavaScript and Python files.')
  const status = await runnerStatus()
  if (status.mode === 'none') throw new Error('Docker is not running on the server. Start Docker Desktop, or set UNSAFE_LOCAL_RUNNER=1.')
  if (!status.ready.includes(language)) throw new Error(`The ${images[language]} image is still downloading. Try again in a few minutes.`)
  const env = mode === 'debug' ? { CR_BREAKPOINTS: JSON.stringify(cleanBreakpoints(breakpoints, list)) } : {}
  if (mode === 'debug') list = [...list.filter(f => !f.path.startsWith('.coderoom/')), { ...harness[language], type: 'file' }]
  const seconds = mode === 'debug' ? DEBUG_S : mode === 'check' ? 20 : RUN_S()

  const started = Date.now()
  let child, finished = false, output = 0, reason = '', tmp
  const name = `coderoom-run-${newId()}`
  let inputLeft = MAX_INPUT
  let inputClosed = false
  let commandCount = 0
  let errLine = ''

  const stop = why => {
    if (finished) return
    reason ||= why
    if (status.mode === 'docker') docker('kill', name)
    child?.kill('SIGKILL')
  }
  const finish = code => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    if (errLine) onData('err', errLine)
    if (tmp) fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }, () => {})
    const took = (Date.now() - started) / 1000
    if (!reason && code === 137) reason = took >= seconds ? 'Time limit reached' : 'Killed: memory limit reached'
    onExit({ code, seconds: took, summary: reason || `Exited with code ${code}` })
  }
  // Debugger events are lines on stderr that start with a marker; everything else is program output.
  const stderr = data => {
    if (mode !== 'debug') return onData('err', data)
    const parts = (errLine + data).split('\n')
    errLine = parts.pop()
    let text = ''
    for (const line of parts) {
      if (line.startsWith(MARK)) {
        try { onDebug(JSON.parse(line.slice(MARK.length))) } catch {}
      } else text += line + '\n'
    }
    if (text) onData('err', text)
  }
  const attach = () => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', data => {
        if (output > MAX_OUTPUT) return
        output += data.length
        if (stream === child.stderr) stderr(data.slice(0, MAX_OUTPUT))
        else onData('out', data.slice(0, MAX_OUTPUT))
        if (output > MAX_OUTPUT) stop('Output limit reached')
      })
    }
    child.stdin.on('error', () => {}) // the program may exit before reading its input
  }
  const timer = setTimeout(stop, (seconds + COMPILE_S + 10) * 1000, 'Time limit reached')

  const write = data => {
    if (finished || inputClosed || !child) return
    const chunk = String(data).slice(0, inputLeft)
    inputLeft -= chunk.length
    child.stdin.write(chunk)
  }
  const end = () => { inputClosed = true; child?.stdin.end() }
  const feed = () => { if (stdin) { write(stdin.endsWith('\n') ? stdin : stdin + '\n'); end() } }

  // Debugger commands: c(ontinue), n(ext), s(tep in), o(ut), q(uit), or "b {json}" for new breakpoints.
  const command = (cmd, data) => {
    if (finished || mode !== 'debug' || !['c', 'n', 's', 'o', 'q', 'b'].includes(cmd)) return
    const text = cmd === 'b' ? `b ${JSON.stringify(cleanBreakpoints(data, list))}` : cmd
    const file = `cmd-${commandCount++}`
    if (status.mode === 'docker') {
      const exec = spawn('docker', ['exec', '-i', '-u', '65534:65534', name, 'sh', '-c', `cat > /tmp/w/.coderoom/${file}.tmp && mv /tmp/w/.coderoom/${file}.tmp /tmp/w/.coderoom/${file}`])
      exec.on('error', () => {})
      exec.stdin.end(text)
    } else {
      fs.writeFileSync(path.join(tmp, '.coderoom', `${file}.tmp`), text)
      fs.renameSync(path.join(tmp, '.coderoom', `${file}.tmp`), path.join(tmp, '.coderoom', file))
    }
  }

  if (status.mode === 'docker') {
    child = spawn('docker', dockerArgs(name, language, containerScript(language, list, entry, seconds, mode), env))
    child.on('error', error => { reason = error.message; finish(-1) })
    child.on('close', finish)
    attach()
    for (const f of list) child.stdin.write(f.content)
    feed()
  } else {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoom-run-'))
    for (const f of list) {
      fs.mkdirSync(path.join(tmp, path.dirname(f.path)), { recursive: true })
      fs.writeFileSync(path.join(tmp, f.path), f.content)
    }
    // Keep server secrets out of the program's environment.
    const childEnv = { ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'JAVA_HOME'].filter(k => process.env[k]).map(k => [k, process.env[k]])), ...env }
    const { compile, run } = commands(language, list, entry, path.join(tmp, '.out'), mode, process.platform === 'win32' ? 'python' : 'python3')
    fs.mkdirSync(path.join(tmp, '.out'))
    const launch = ([cmd, ...args], next) => {
      child = spawn(cmd, args, { cwd: tmp, env: childEnv })
      child.on('error', error => { reason = `Could not start ${cmd}: ${error.message}`; finish(-1) })
      child.on('close', code => next(code ?? 137))
      attach()
    }
    const execute = () => {
      clearTimeout(timer)
      const limit = setTimeout(stop, seconds * 1000, 'Time limit reached')
      launch(run, code => { clearTimeout(limit); finish(code) })
      feed()
    }
    if (compile) launch(compile, code => code === 0 && !reason ? execute() : finish(code))
    else execute()
  }
  return { write, end, stop: () => stop('Stopped'), command }
}

// ---------- Problems ----------
// Turns compiler output (gcc, javac, node --check, the Python check above) into {path, line, col, severity, message}.
export function parseProblems (text, files) {
  const lines = text.replace(/\r/g, '').split('\n')
  const known = files.map(f => f.path)
  const fileOf = raw => {
    const clean = raw.replace(/\\/g, '/').replace(/^.*?\/tmp\/w\//, '').replace(/^\.\//, '')
    return known.find(p => clean === p || clean.endsWith('/' + p)) ?? null
  }
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.+?):(\d+):(?:(\d+):)?\s*(?:fatal )?(error|warning):\s*(.*)$/.exec(lines[i])
    if (m) {
      const file = fileOf(m[1])
      if (!file) continue
      let col = Number(m[3]) || 0
      // javac gives no column: it points at it with a caret two lines down.
      if (!col) for (const next of lines.slice(i + 1, i + 3)) if (/^\s*\^\s*$/.test(next)) col = next.indexOf('^') + 1
      out.push({ path: file, line: Number(m[2]), col: col || 1, severity: m[4], message: m[5] })
      continue
    }
    // node --check: "path:line", the code, a caret, then "SyntaxError: message".
    const js = /^(.+):(\d+)$/.exec(lines[i])
    if (js && fileOf(js[1])) {
      const caret = lines.slice(i + 1, i + 4).find(l => /^\s*\^+\s*$/.test(l))
      const error = lines.slice(i + 1, i + 8).find(l => /^\w*Error: /.test(l))
      if (error) out.push({ path: fileOf(js[1]), line: Number(js[2]), col: caret ? caret.indexOf('^') + 1 : 1, severity: 'error', message: error })
    }
  }
  return out.slice(0, 200)
}

export function checkFile ({ files, entry }) {
  return new Promise((resolve, reject) => {
    let text = ''
    startRun({
      files, entry, mode: 'check',
      onData: (_stream, data) => { text += data },
      onExit: () => resolve(parseProblems(text, files)),
    }).catch(reject)
  })
}
