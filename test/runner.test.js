// Runs real programs. Uses Docker when it is up; otherwise the local fallback.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runnerStatus, startRun } from '../lib/runner.js'

process.env.UNSAFE_LOCAL_RUNNER = '1'
process.env.RUN_TIMEOUT_S = '8'

const run = (entry, files, stdin) => new Promise((resolve, reject) => {
  let out = ''
  startRun({
    entry,
    files: Object.entries(files).map(([path, content]) => ({ path, content, type: 'file' })),
    stdin,
    onData: (_stream, data) => { out += data },
    onExit: result => resolve({ ...result, out }),
  }).catch(reject)
})

const status = await runnerStatus()
const need = language => status.ready.includes(language) ? false : `${language} is not available`

test(`javascript with stdin and a second file (${status.mode})`, { skip: need('javascript') }, async () => {
  const r = await run('main.js', {
    'main.js': "const {hi} = require('./lib/hi.js'); let s=''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => console.log(hi(s.trim())))",
    'lib/hi.js': "exports.hi = n => 'hi ' + n",
  }, 'Ada')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /hi Ada/)
})

test('python', { skip: need('python') }, async () => {
  const r = await run('main.py', { 'main.py': 'print(int(input()) * 2)' }, '21')
  assert.match(r.out, /42/, r.summary)
})

test('c++', { skip: need('cpp') }, async () => {
  const r = await run('main.cpp', { 'main.cpp': '#include <iostream>\nint twice(int);\nint main(){int n;std::cin>>n;std::cout<<twice(n)<<"\\n";}', 'twice.cpp': 'int twice(int n){return n*2;}' }, '21')
  assert.match(r.out, /42/, r.summary + r.out)
})

test('java', { skip: need('java') }, async () => {
  const r = await run('Main.java', { 'Main.java': 'public class Main { public static void main(String[] a) { System.out.println(Helper.value()); } }', 'Helper.java': 'class Helper { static int value() { return 42; } }' })
  assert.match(r.out, /42/, r.summary + r.out)
})

test('an endless loop is stopped', { skip: need('javascript'), timeout: 60000 }, async () => {
  const r = await run('loop.js', { 'loop.js': 'for (;;) {}' })
  assert.equal(r.summary, 'Time limit reached')
})

test('the sandbox has no network and limited memory', { skip: status.mode === 'docker' ? need('python') : 'needs Docker', timeout: 60000 }, async () => {
  const net = await run('net.py', { 'net.py': 'import socket\ntry:\n  socket.create_connection(("1.1.1.1", 80), 3); print("REACHED")\nexcept OSError:\n  print("blocked")' })
  assert.match(net.out, /blocked/)
  const mem = await run('mem.py', { 'mem.py': 'x = bytearray(600 * 1024 * 1024)\nprint("ALLOCATED")' })
  assert.doesNotMatch(mem.out, /ALLOCATED/)
  assert.notEqual(mem.code, 0)
})
