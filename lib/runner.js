// Runs one file of a project. Default: a locked-down Docker container per run.
// UNSAFE_LOCAL_RUNNER=1 runs on this machine instead when Docker is unavailable (no sandbox).
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nameOk, newId } from '../shared/tree.js'

const RUN_S = () => Number(process.env.RUN_TIMEOUT_S) || 30
const COMPILE_S = 30
const MAX_OUTPUT = 100_000
const MAX_INPUT = 64 * 1024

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

function commands (language, files, entry, out) {
  const dir = path.posix.dirname(entry)
  const main = `./${entry}` // never starts with '-'
  if (language === 'javascript') return { run: ['node', main] }
  if (language === 'python') return { run: [process.platform === 'win32' ? 'python' : 'python3', '-u', main] }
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
export function containerScript (language, files, entry, runSeconds = RUN_S()) {
  const q = s => `'${s}'`
  const lines = ['set -e', 'mkdir -p /tmp/w /tmp/out', 'cd /tmp/w']
  for (const f of files) {
    if (f.path.includes('/')) lines.push(`mkdir -p ${q('./' + path.posix.dirname(f.path))}`)
    lines.push(`head -c ${Buffer.byteLength(f.content)} > ${q('./' + f.path)}`)
  }
  const { compile, run } = commands(language, files, entry, '/tmp/out')
  if (language === 'python') run[0] = 'python'
  if (compile) lines.push(`timeout -s KILL ${COMPILE_S} ${compile.map(q).join(' ')}`)
  const buffered = language === 'cpp' ? 'stdbuf -oL ' : ''
  lines.push(`exec timeout -s KILL ${runSeconds} ${buffered}${run.map(q).join(' ')}`)
  return lines.join('\n')
}

export function dockerArgs (name, language, script) {
  return ['run', '-i', '--rm', '--name', name, '--pull', 'never',
    '--network', 'none', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '--pids-limit', '128',
    '--read-only', '--tmpfs', '/tmp:rw,exec,size=64m', '--user', '65534:65534', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '-e', 'HOME=/tmp', images[language], 'sh', '-c', script]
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

// Returns {write, end, stop}. onExit is called exactly once with a one-line summary.
export async function startRun ({ files, entry, stdin = '', onData, onExit }) {
  const language = languageOf(entry)
  if (!language) throw new Error('Only .js, .py, .cpp and .java files can be run.')
  const list = safeFiles(files)
  if (!list.some(f => f.path === entry)) throw new Error('File not found.')
  const status = await runnerStatus()
  if (status.mode === 'none') throw new Error('Docker is not running on the server. Start Docker Desktop, or set UNSAFE_LOCAL_RUNNER=1.')
  if (!status.ready.includes(language)) throw new Error(`The ${images[language]} image is still downloading. Try again in a few minutes.`)

  const started = Date.now()
  let child, finished = false, output = 0, reason = '', tmp
  const name = `coderoom-run-${newId()}`
  let inputLeft = MAX_INPUT
  let inputClosed = false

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
    if (tmp) fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }, () => {})
    const seconds = (Date.now() - started) / 1000
    if (!reason && code === 137) reason = seconds >= RUN_S() ? 'Time limit reached' : 'Killed: memory limit reached'
    onExit({ code, seconds, summary: reason || `Exited with code ${code}` })
  }
  const attach = () => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', data => {
        if (output > MAX_OUTPUT) return
        output += data.length
        onData(stream === child.stderr ? 'err' : 'out', data.slice(0, MAX_OUTPUT))
        if (output > MAX_OUTPUT) stop('Output limit reached')
      })
    }
    child.stdin.on('error', () => {}) // the program may exit before reading its input
  }
  const timer = setTimeout(stop, (RUN_S() + COMPILE_S + 10) * 1000, 'Time limit reached')

  const write = data => {
    if (finished || inputClosed || !child) return
    const chunk = String(data).slice(0, inputLeft)
    inputLeft -= chunk.length
    child.stdin.write(chunk)
  }
  const end = () => { inputClosed = true; child?.stdin.end() }
  const feed = () => { if (stdin) { write(stdin.endsWith('\n') ? stdin : stdin + '\n'); end() } }

  if (status.mode === 'docker') {
    child = spawn('docker', dockerArgs(name, language, containerScript(language, list, entry)))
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
    const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'JAVA_HOME'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
    const { compile, run } = commands(language, list, entry, path.join(tmp, '.out'))
    const launch = ([cmd, ...args], next) => {
      child = spawn(cmd, args, { cwd: tmp, env })
      child.on('error', error => { reason = `Could not start ${cmd}: ${error.message}`; finish(-1) })
      child.on('close', code => next(code ?? 137))
      attach()
    }
    const execute = () => {
      clearTimeout(timer)
      const limit = setTimeout(stop, RUN_S() * 1000, 'Time limit reached')
      launch(run, code => { clearTimeout(limit); finish(code) })
      feed()
    }
    if (compile) {
      fs.mkdirSync(path.join(tmp, '.out'))
      launch(compile, code => code === 0 && !reason ? execute() : finish(code))
    } else execute()
  }
  return { write, end, stop: () => stop('Stopped') }
}
