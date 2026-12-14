import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { addNode, canMove, exportProject, nameOk, readTree, replaceText, restoreProject, textOf } from '../shared/tree.js'
import { limiter, sign, verify } from '../lib/auth.js'
import { containerScript, dockerArgs, languageOf } from '../lib/runner.js'

test('names', () => {
  for (const ok of ['a.js', 'Main.java', '.env', 'my file.py']) assert.ok(nameOk(ok), ok)
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', "a'b", '-rf', 'x ', 'a'.repeat(65)]) assert.ok(!nameOk(bad), bad)
})

test('concurrent moves cannot lose files in a loop', () => {
  const a = new Y.Doc()
  const one = addNode(a, { name: 'one', type: 'folder' })
  const two = addNode(a, { name: 'two', type: 'folder' })
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  assert.ok(canMove(readTree(a), one, two))
  a.getMap('files').get(one).set('parent', two)
  assert.ok(!canMove(readTree(a), two, one), 'into own child')
  b.getMap('files').get(two).set('parent', one)
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  const paths = [...readTree(a).values()].map(n => n.path)
  assert.equal(paths.length, 2)
  assert.ok(paths.every(p => p.split('/').length <= 2), paths.join())
})

test('duplicate names get distinct paths', () => {
  const doc = new Y.Doc()
  addNode(doc, { name: 'a.js' })
  addNode(doc, { name: 'a.js' })
  assert.deepEqual(exportProject(doc).map(f => f.path).sort(), ['a (2).js', 'a.js'])
})

test('restore brings back deleted files and old text', () => {
  const doc = new Y.Doc()
  const id = addNode(doc, { name: 'a.js', content: 'abc def ghi' })
  const saved = exportProject(doc)
  replaceText(textOf(doc, id), 'abc XYZ ghi!')
  assert.equal(String(textOf(doc, id)), 'abc XYZ ghi!')
  addNode(doc, { name: 'b.js' })
  restoreProject(doc, saved)
  assert.deepEqual(exportProject(doc).map(f => [f.path, f.content]), [['a.js', 'abc def ghi']])
})

test('tokens expire and cannot be altered', () => {
  const jwt = sign({ sub: 'u1' }, 's3cret')
  assert.equal(verify(jwt, 's3cret').sub, 'u1')
  assert.equal(verify(jwt, 'other'), null)
  assert.equal(verify(sign({ sub: 'u1' }, 's3cret', -1), 's3cret'), null)
  const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${jwt.split('.')[1]}.`
  assert.equal(verify(none, 's3cret'), null)
})

test('rate limiter', () => {
  const allow = limiter(3, 1)
  assert.deepEqual([1, 2, 3, 4].map(() => allow('ip')), [true, true, true, false])
  assert.ok(allow('other'))
})

test('the sandbox is locked down', () => {
  assert.equal(languageOf('a/Main.java'), 'java')
  assert.equal(languageOf('notes.txt'), null)
  const script = containerScript('cpp', [{ path: 'main.cpp', content: 'é', type: 'file' }], 'main.cpp', 5)
  assert.ok(script.includes('head -c 2 >'), 'byte length, not character count')
  const args = dockerArgs('x', 'python', script).join(' ')
  for (const flag of ['--network none', '--memory 256m', '--pids-limit', '--read-only', '--user 65534:65534', '--cap-drop ALL', '--pull never']) assert.ok(args.includes(flag), flag)
})

test('format document for C++ and Java indents by brackets and ignores strings', async () => {
  const { reindent, tidyPython } = await import('../shared/format.js')
  assert.equal(reindent('int main(){\nif (x) {\ncout << "}{"; // }\n}\nreturn 0;\n}', '  '), 'int main(){\n  if (x) {\n    cout << "}{"; // }\n  }\n  return 0;\n}')
  assert.equal(reindent('call({\na: 1\n})'), 'call({\n  a: 1\n})')
  assert.equal(tidyPython('if x:\n\ty = 1   \n\n\n'), 'if x:\n    y = 1\n')
})

test('every cursor colour has AA contrast with white text', async () => {
  const { COLORS } = await import('../lib/api.js')
  const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0)
  for (const c of COLORS) assert.ok(1.05 / (lum(c) + 0.05) >= 4.5, c)
})
