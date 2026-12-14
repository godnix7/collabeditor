// "Format document" for the languages Monaco cannot format itself.
// shortcut: re-indents by brackets only; it does not wrap lines or space operators. Use clang-format if that is needed.
export function reindent (code, unit = '  ') {
  const open = [] // line number of each unclosed bracket
  let comment = false
  return code.split('\n').map((raw, n) => {
    const line = raw.trim()
    const inComment = comment
    let i = 0
    // Closers at the start of a line pull that line back out.
    if (!inComment) while (i < line.length && '})]'.includes(line[i])) { open.pop(); i++ }
    const depth = new Set(open).size
    for (let quote = ''; i < line.length; i++) {
      const c = line[i]
      if (comment) { if (c === '*' && line[i + 1] === '/') { comment = false; i++ } } else if (quote) { if (c === '\\') i++; else if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
      else if (c === '/' && line[i + 1] === '/') break
      else if (c === '/' && line[i + 1] === '*') { comment = true; i++ } else if ('{(['.includes(c)) open.push(n)
      else if ('})]'.includes(c)) open.pop()
    }
    if (!line) return ''
    if (inComment) return unit.repeat(depth) + (line.startsWith('*') ? ' ' : '') + line
    if (line.startsWith('#')) return line
    const label = /^(public|private|protected)\s*:$/.test(line)
    return unit.repeat(Math.max(0, depth - (label ? 1 : 0))) + line
  }).join('\n')
}

// Python's indentation is meaning, so only whitespace that cannot change it is cleaned.
export const tidyPython = (code, size = 4) =>
  code.split('\n').map(l => l.replace(/^\t+/, t => ' '.repeat(t.length * size)).replace(/[ \t]+$/, '')).join('\n').replace(/\n*$/, '\n')
