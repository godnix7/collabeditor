// The AI assistant: chat, explain, fix and inline completion.
// Provider "anthropic" calls Claude with the user's own key; "stub" answers locally so the feature works without one.
import Anthropic from '@anthropic-ai/sdk'
import { reindent, tidyPython } from '../shared/format.js'

export const PROVIDERS = ['stub', 'anthropic']
export const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
export const DEFAULT_MODEL = 'claude-opus-5-5'

const SYSTEM = `You are the coding assistant inside CodeRoom, a collaborative code editor used by students.
Answer in Markdown, briefly and concretely. When you change a file, give the complete new file in one fenced code block.`
const COMPLETE_SYSTEM = `You complete code at the cursor, marked <CURSOR>. Reply with only the text to insert there:
no explanation, no code fences, nothing that repeats the code before or after the cursor. Keep it short: at most a few lines.
If nothing useful fits, reply with nothing.`

const clip = (text, max) => String(text ?? '').slice(0, max)
const fence = (language, code) => `\`\`\`${language}\n${code}\n\`\`\``

function prompt (req) {
  const file = req.file ? `File: ${req.file} (${req.language})\n${fence(req.language, clip(req.code, 60000))}` : 'No file is open.'
  const problems = req.problems?.length ? `\nProblems reported by the checker:\n${req.problems.map(p => `- line ${p.line}: ${p.message}`).join('\n')}` : ''
  if (req.mode === 'explain') {
    const part = req.selection ? `Explain this part of the file:\n${fence(req.language, clip(req.selection, 20000))}` : 'Explain what this file does and how.'
    return `${file}\n\n${part}`
  }
  if (req.mode === 'fix') return `${file}${problems}\n\nFix the bugs and problems in this file. Reply with the complete corrected file in one fenced code block, then one or two sentences on what you changed.`
  return null
}

export async function askAi (req, { key, model }) {
  if (!key) return { text: stub(req), stub: true }
  const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: req.mode === 'complete' ? 20000 : 120000 })
  const params = { model: MODELS.includes(model) ? model : DEFAULT_MODEL, max_tokens: 16000, system: SYSTEM }
  if (req.mode === 'complete') {
    // Low effort: completions must come back fast and are not worth deep thinking.
    Object.assign(params, { max_tokens: 4000, system: COMPLETE_SYSTEM, output_config: { effort: 'low' } })
    params.messages = [{ role: 'user', content: `File: ${req.file}\n${clip(req.prefix, 6000)}<CURSOR>${clip(req.suffix, 2000)}` }]
  } else if (req.mode === 'chat') {
    const history = (req.messages ?? []).slice(-12).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: clip(m.text, 20000) })).filter(m => m.content)
    if (history.at(-1)?.role !== 'user') throw new Error('Nothing to answer.')
    if (req.file) history[history.length - 1] = { role: 'user', content: `File: ${req.file} (${req.language})\n${fence(req.language, clip(req.code, 60000))}\n\n${history.at(-1).content}` }
    while (history[0]?.role === 'assistant') history.shift()
    params.messages = history
  } else {
    params.messages = [{ role: 'user', content: prompt(req) }]
  }
  // Haiku has no server-side fallback; the others retry a declined request on another model.
  const fallback = params.model === 'claude-haiku-5-5' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
  let response
  try {
    response = await client.beta.messages.create({ ...params, ...fallback })
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new Error('The AI key was rejected. Check it in Settings, AI.')
    if (error instanceof Anthropic.RateLimitError) throw new Error('The AI provider is rate limiting this key. Try again shortly.')
    if (error instanceof Anthropic.APIError) throw new Error(`The AI provider returned an error (${error.status ?? 'network'}).`)
    throw error
  }
  if (response.stop_reason === 'refusal') return { text: 'The model declined this request.', model: response.model }
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('')
  return { text: req.mode === 'complete' ? text.replace(/^```\w*\n?|\n?```$/g, '') : text, model: response.model }
}

// ---------- Stub mode ----------
const functionsIn = code => [...String(code).matchAll(/(?:function\s+(\w+)|def\s+(\w+)|(?:class)\s+(\w+)|(?:int|void|double|String|bool|auto)\s+(\w+)\s*\([^;]*\)\s*\{)/g)].map(m => m.slice(1).find(Boolean))

const completions = [
  [/console\.$/, 'log()'],
  [/\bfor \($/, 'let i = 0; i < 10; i++'],
  [/\bfor \w+ in $/, 'range(10):'],
  [/\bprint\($/, '"Hello"'],
  [/System\.out\.$/, 'println()'],
  [/std::cout << $/, '"Hello" << std::endl;'],
  [/\bdef main\($/, '):'],
]

function stub (req) {
  const note = '\n\n_Stub mode: no AI provider is set. Add a key in Settings, AI, for real answers._'
  if (req.mode === 'complete') {
    const line = String(req.prefix ?? '').split('\n').at(-1)
    return completions.find(([pattern]) => pattern.test(line))?.[1] ?? ''
  }
  const code = String(req.code ?? '')
  const lines = code ? code.split('\n').length : 0
  const names = functionsIn(code)
  if (req.mode === 'explain') {
    const target = req.selection ? `The selection has ${req.selection.split('\n').length} lines` : `${req.file} is a ${req.language} file with ${lines} lines`
    return `${target}.${names.length ? ` It defines: ${names.map(n => `\`${n}\``).join(', ')}.` : ''}${note}`
  }
  if (req.mode === 'fix') {
    const fixed = req.language === 'python' ? tidyPython(code) : reindent(code.replace(/[ \t]+$/gm, ''))
    const changed = fixed !== code
    return `${changed ? 'Re-indented the file and removed trailing spaces.' : 'No formatting problems found.'}${req.problems?.length ? ` The checker reports ${req.problems.length} problem(s) a real model could fix.` : ''}\n\n${fence(req.language, fixed)}${note}`
  }
  const question = (req.messages ?? []).at(-1)?.text ?? ''
  return `You asked: “${clip(question, 200)}”.${req.file ? ` The open file, ${req.file}, has ${lines} lines${names.length ? ` and defines ${names.map(n => `\`${n}\``).join(', ')}` : ''}.` : ''}${note}`
}
