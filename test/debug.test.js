// The debugger and the problem checker, against real programs (Docker, or the local fallback).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkFile, runnerStatus, startRun } from '../lib/runner.js'

process.env.UNSAFE_LOCAL_RUNNER = '1'
const status = await runnerStatus()
const need = language => status.ready.includes(language) ? false : `${language} is not available`
const project = files => Object.entries(files).map(([path, content]) => ({ path, content, type: 'file' }))

// Starts a debug session and returns helpers to wait for pauses and send commands.
function session (entry, files, breakpoints) {
  const events = []
  let out = ''
  let exit
  const done = new Promise(resolve => { exit = resolve })
  const started = startRun({
    entry, files: project(files), mode: 'debug', breakpoints,
    onData: (_s, d) => { out += d },
    onDebug: e => events.push(e),
    onExit: exit,
  })
  const waitPause = async n => {
    for (let i = 0; i < 400; i++) {
      const paused = events.filter(e => e.event === 'paused')
      if (paused.length >= n) return paused[n - 1]
      await new Promise(r => setTimeout(r, 50))
    }
    assert.fail(`no pause ${n}; output: ${out}`)
  }
  return { started, waitPause, done, out: () => out, send: async (c, d) => (await started).command(c, d) }
}

for (const [language, entry, files, line, name] of [
  ['python', 'main.py', { 'main.py': 'from helper import double\ntotal = 0\nfor i in range(3):\n    total += double(i)\nprint("total", total)\n', 'helper.py': 'def double(n):\n    result = n * 2\n    return result\n' }, 4, 'double'],
  ['javascript', 'main.js', { 'main.js': "const { double } = require('./helper')\nlet total = 0\nfor (let i = 0; i < 3; i++) {\n  total += double(i)\n}\nconsole.log('total', total)\n", 'helper.js': 'exports.double = n => {\n  const result = n * 2\n  return result\n}\n' }, 4, 'exports.double'],
]) {
  test(`${language} debugger: breakpoint, variables, step in, continue (${status.mode})`, { skip: need(language), timeout: 90000 }, async () => {
    const s = session(entry, files, { [entry]: [line] })
    const first = await s.waitPause(1)
    assert.equal(first.stack[0].file, entry)
    assert.equal(first.stack[0].line, line)
    assert.equal(first.variables.find(v => v.name === 'total')?.value, '0')
    await s.send('s') // into double()
    const inside = await s.waitPause(2)
    assert.equal(inside.stack[0].file, entry.replace('main', 'helper'))
    assert.ok(inside.stack.length >= 2, 'call stack has the caller')
    await s.send('b', {}) // remove breakpoints, then run to the end
    await s.send('c')
    const result = await s.done
    assert.equal(result.code, 0, s.out())
    assert.match(s.out(), /total 6/)
    assert.equal(typeof name, 'string')
  })
}

test('problems: syntax and compile errors with line and column', { timeout: 120000 }, async t => {
  const cases = [
    ['python', 'bad.py', 'x = 1\nif x\n    print(x)\n', 2],
    ['javascript', 'bad.js', 'const a = 1\nconsole.log(a\n', 3],
    ['cpp', 'bad.cpp', '#include <iostream>\nint main() {\n  int x = 1\n  return x;\n}\n', 3],
    ['java', 'Bad.java', 'public class Bad {\n  public static void main(String[] a) {\n    int x = 1\n  }\n}\n', 3],
  ]
  for (const [language, entry, content, line] of cases) {
    if (need(language)) { t.diagnostic(`${language} skipped`); continue }
    const problems = await checkFile({ entry, files: project({ [entry]: content }) })
    assert.ok(problems.length, `${language}: no problems found`)
    assert.equal(problems[0].path, entry)
    assert.ok(Math.abs(problems[0].line - line) <= 1, `${language}: line ${problems[0].line}`)
    assert.equal(problems[0].severity, 'error')
    const clean = await checkFile({ entry, files: project({ [entry]: { python: 'print(1)\n', javascript: 'console.log(1)\n', cpp: 'int main() { return 0; }\n', java: 'public class Bad { public static void main(String[] a) {} }\n' }[language] }) })
    assert.deepEqual(clean.filter(p => p.severity === 'error'), [], language)
  }
})
