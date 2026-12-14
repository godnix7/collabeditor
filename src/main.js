import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { cpp } from '@codemirror/lang-cpp'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { java } from '@codemirror/lang-java'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

const $ = id => document.getElementById(id)
const languages = {
  javascript: ['JavaScript', () => javascript()],
  typescript: ['TypeScript', () => javascript({ typescript: true })],
  python: ['Python', python],
  java: ['Java', java],
  cpp: ['C / C++', cpp],
  html: ['HTML', html],
  css: ['CSS', css],
}

const room = new URLSearchParams(location.search).get('room')
if (room && /^[A-Za-z0-9_-]{1,64}$/.test(room)) openRoom(room)
else showLobby()

function showLobby () {
  $('lobby').hidden = false
  const go = code => { location.search = new URLSearchParams({ room: code }) }
  $('create').onclick = () => go(Array.from(crypto.getRandomValues(new Uint8Array(5)), b => b.toString(16).padStart(2, '0')).join(''))
  $('join').onsubmit = event => {
    event.preventDefault()
    go($('room-input').value)
  }
}

function openRoom (room) {
  $('app').hidden = false
  $('room').textContent = room
  document.title = `${room} - CodeRoom`

  const doc = new Y.Doc()
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  // disableBc: every change goes through the server, even between tabs of one browser.
  const provider = new WebsocketProvider(`${protocol}//${location.host}/ws`, room, doc, { disableBc: true })
  const text = doc.getText('code')
  const settings = doc.getMap('settings')

  // Presence
  const hue = Math.floor(Math.random() * 360)
  const user = {
    name: sessionStorage.getItem('name') || `Guest ${Math.floor(Math.random() * 1000)}`,
    color: `hsl(${hue} 70% 45%)`,
    colorLight: `hsl(${hue} 70% 45% / 0.3)`,
  }
  provider.awareness.setLocalStateField('user', user)
  $('name').value = user.name
  $('name').onchange = () => {
    user.name = $('name').value.trim() || user.name
    $('name').value = user.name
    sessionStorage.setItem('name', user.name)
    provider.awareness.setLocalStateField('user', { ...user })
  }

  const showUsers = () => {
    const items = [...provider.awareness.getStates()].filter(([, state]) => state.user).map(([id, state]) => {
      const li = document.createElement('li')
      li.textContent = state.user.name + (id === doc.clientID ? ' (you)' : '')
      li.style.borderColor = state.user.color
      return li
    })
    $('users').replaceChildren(...items)
  }
  provider.awareness.on('change', showUsers)
  showUsers()

  provider.on('status', ({ status }) => {
    $('status').textContent = status === 'connected' ? 'connected' : `${status} (edits are kept and will sync)`
    $('status').className = status
  })

  // Editor. CodeMirror's own history is left out on purpose: Yjs undo only reverts your edits.
  const language = new Compartment()
  const view = new EditorView({
    parent: $('editor'),
    state: EditorState.create({
      doc: text.toString(),
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        highlightSelectionMatches(),
        keymap.of([...yUndoManagerKeymap, ...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...defaultKeymap, indentWithTab]),
        oneDark,
        language.of(javascript()),
        EditorView.contentAttributes.of({ 'aria-label': 'Shared code editor' }),
        yCollab(text, provider.awareness, { undoManager: new Y.UndoManager(text) }),
      ],
    }),
  })
  view.focus()

  // The language is part of the shared document, so everyone sees the same highlighting.
  const select = $('language')
  select.replaceChildren(...Object.entries(languages).map(([value, [label]]) => new Option(label, value)))
  const applyLanguage = () => {
    const key = Object.hasOwn(languages, settings.get('language')) ? settings.get('language') : 'javascript'
    select.value = key
    view.dispatch({ effects: language.reconfigure(languages[key][1]()) })
  }
  select.onchange = () => settings.set('language', select.value)
  settings.observe(applyLanguage)
  applyLanguage()

  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      $('copy').textContent = 'Copied!'
      setTimeout(() => { $('copy').textContent = 'Copy invite link' }, 1500)
    } catch {
      // Clipboard needs https or localhost
      prompt('Copy this invite link:', location.href)
    }
  }
}
