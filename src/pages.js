// Every page except the room itself.
import { ago, api, avatar, ask, button, empty, errorState, h, icon, loading, logo, setTheme, theme, themeButton, toast } from './ui.js'

const signOut = async app => {
  await api('POST', 'logout').catch(() => {})
  app.user = null
  app.go('/')
}

function topbar ({ app }) {
  const links = app.user
    ? [h('a', { href: '/dashboard' }, 'Rooms'), h('a', { href: '/settings' }, 'Settings'),
        themeButton(t => api('PATCH', 'me', { settings: { theme: t } }).catch(() => {})),
        button('Log out', { kind: 'ghost', icon: 'LogOut', onclick: () => signOut(app) })]
    : [themeButton(), h('a', { href: '/login' }, 'Log in'), h('a.btn.primary', { href: '/signup' }, 'Sign up')]
  return h('header.topbar', null, logo(), h('nav', { 'aria-label': 'Main' }, links))
}

const footer = () => h('footer.foot', null,
  h('span', null, 'CodeRoom, a final-year engineering project'),
  h('nav', { 'aria-label': 'Footer' }, h('a', { href: '/login' }, 'Log in'), h('a', { href: '/signup' }, 'Sign up'), h('a', { href: '/dashboard' }, 'Rooms')))

const page = (context, cls, ...children) => context.root.replaceChildren(topbar(context), h(`main.${cls}`, { id: 'main' }, children), cls === 'home' ? footer() : '')

export function home (context) {
  const { app } = context
  const feature = (name, title, body) => h('li', null, icon(name, 20), h('h3', null, title), h('p', null, body))
  const step = (n, title, body) => h('li', null, h('span.step', null, n), h('h3', null, title), h('p', null, body))
  const shot = h('img', { alt: 'The CodeRoom editor with a file tree, another person’s cursor, the terminal and the people panel', width: 1440, height: 900 })
  const paint = () => { shot.src = `/img/editor-${theme()}.png` }
  shot.onerror = () => { shot.closest('figure').hidden = true }
  paint()
  addEventListener('themechange', paint)
  page(context, 'home',
    h('section.hero', null,
      h('h1', null, 'Write and run code together, live'),
      h('p', null, 'A shared editor for pairs, study groups and interviews. Everyone types in the same files, sees each other’s cursors, and runs the program in one terminal.'),
      h('div.row', null,
        h('a.btn.primary.large', { href: app.user ? '/dashboard' : '/signup' }, app.user ? 'Open your rooms' : 'Create an account'),
        button('How it works', { kind: 'large', onclick: () => document.getElementById('how').scrollIntoView() })),
      h('figure', null, shot)),
    h('section', { 'aria-labelledby': 'features' },
      h('h2', { id: 'features' }, 'What you get'),
      h('ul.features', null,
        feature('CodeXml', 'The VS Code editor engine', 'Monaco with highlighting, completion, minimap, multiple cursors, find and replace.'),
        feature('FolderTree', 'Whole projects', 'Folders, files and tabs that stay in step for everyone, without merge conflicts.'),
        feature('MousePointer2', 'See each other', 'Named cursors, selections and live mouse pointers. Follow a teammate with one click.'),
        feature('SquareTerminal', 'Run it', 'JavaScript, Python, C++ and Java in an isolated container, with shared input and output.'),
        feature('History', 'Nothing gets lost', 'Automatic snapshots, restore any version, per-person undo, and zip download.'),
        feature('ShieldCheck', 'You control the room', 'Owner, editor and viewer roles, invite links, lock the room or remove someone.'))),
    h('section', { id: 'how', 'aria-labelledby': 'how-title' },
      h('h2', { id: 'how-title' }, 'How it works'),
      h('ol.steps', null,
        step(1, 'Create a room', 'Name it and you are in, with a starter file ready.'),
        step(2, 'Send the invite link', 'Choose whether people join as editors or viewers.'),
        step(3, 'Code together', 'Edits merge character by character, even after someone has been offline.'))))
  return () => removeEventListener('themechange', paint)
}

// ---------- Accounts ----------
const field = (label, attrs) => {
  const input = h('input', attrs)
  return [h('label.field', null, h('span', null, label), input), input]
}

function authForm (context, { title, intro, fields, submit, links, onSubmit }) {
  const note = h('p.form-error', { role: 'alert', hidden: true })
  const send = h('button.btn.primary', { type: 'submit' }, submit)
  const form = h('form.panel.auth', {
    onsubmit: async event => {
      event.preventDefault()
      note.hidden = true
      send.disabled = true
      try {
        await onSubmit(form)
      } catch (error) {
        note.textContent = error.message
        note.hidden = false
      }
      send.disabled = false
    },
  }, h('h1', null, title), intro && h('p.muted', null, intro), fields, note, send, h('p.muted.links', null, links))
  page(context, 'center', form)
  form.querySelector('input')?.focus()
}

const next = () => {
  const to = new URLSearchParams(location.search).get('next')
  return /^\/(room|invite)\/[\w-]+$|^\/(dashboard|settings)$/.test(to ?? '') ? to : '/dashboard'
}

export function signup (context) {
  const [nameRow, name] = field('Name', { required: true, maxlength: 32, autocomplete: 'name' })
  const [emailRow, email] = field('Email', { type: 'email', required: true, maxlength: 120, autocomplete: 'email' })
  const [passRow, password] = field('Password (at least 8 characters)', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })
  authForm(context, {
    title: 'Create your account',
    fields: [nameRow, emailRow, passRow],
    submit: 'Sign up',
    links: ['Already have an account? ', h('a', { href: '/login' + location.search }, 'Log in')],
    async onSubmit () {
      context.app.user = (await api('POST', 'signup', { name: name.value, email: email.value, password: password.value })).user
      await context.app.go(next())
    },
  })
}

export function login (context) {
  const [emailRow, email] = field('Email', { type: 'email', required: true, autocomplete: 'email' })
  const [passRow, password] = field('Password', { type: 'password', required: true, autocomplete: 'current-password' })
  authForm(context, {
    title: 'Log in',
    fields: [emailRow, passRow],
    submit: 'Log in',
    links: [h('a', { href: '/forgot' }, 'Forgot password?'), h('span', null, ' · '), h('a', { href: '/signup' + location.search }, 'Create an account')],
    async onSubmit () {
      context.app.user = (await api('POST', 'login', { email: email.value, password: password.value })).user
      if (context.app.user.settings.theme) setTheme(context.app.user.settings.theme)
      await context.app.go(next())
    },
  })
}

export function forgot (context) {
  const [emailRow, email] = field('Email', { type: 'email', required: true, autocomplete: 'email' })
  authForm(context, {
    title: 'Reset your password',
    intro: 'Enter your email and we will send a link that works for one hour.',
    fields: [emailRow],
    submit: 'Send reset link',
    links: [h('a', { href: '/login' }, 'Back to log in')],
    async onSubmit (form) {
      await api('POST', 'forgot', { email: email.value })
      form.replaceChildren(h('h1', null, 'Check your email'), h('p.muted', null, 'If an account exists for that address, a reset link is on its way. If this server has no mail set up, the link is printed in the server console.'), h('a.btn', { href: '/login' }, 'Back to log in'))
    },
  })
}

export function reset (context) {
  const token = new URLSearchParams(location.search).get('token') ?? ''
  const [passRow, password] = field('New password', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })
  authForm(context, {
    title: 'Choose a new password',
    fields: [passRow],
    submit: 'Save password',
    links: [h('a', { href: '/forgot' }, 'Ask for a new link')],
    async onSubmit () {
      await api('POST', 'reset', { token, password: password.value })
      context.app.user = null
      toast('Password changed. Log in with the new one.')
      await context.app.go('/login')
    },
  })
}

// ---------- Dashboard ----------
export async function dashboard (context) {
  const list = h('div.dash-list', null, loading('Loading your rooms'))
  const [nameRow, name] = field('New room name', { required: true, maxlength: 60, placeholder: 'e.g. Data structures lab' })
  const template = h('select', { 'aria-label': 'Starter project' }, h('option', { value: '' }, 'Welcome file'))
  api('GET', 'templates').then(({ templates }) => template.append(...templates.map(t => h('option', { value: t.id }, t.label)))).catch(() => {})
  const templateRow = h('label.field', null, h('span', null, 'Start with'), template)
  const [codeRow, code] = field('Invite link or code', { required: true, maxlength: 300 })
  const action = (rows, label, kind, run) => h('form.panel.inline-form', {
    onsubmit: async event => {
      event.preventDefault()
      try { await context.app.go(`/room/${(await run()).id}`) } catch (error) { toast(error.message, 'err') }
    },
  }, rows, h(`button.btn${kind}`, { type: 'submit' }, label))
  page(context, 'dash',
    h('h1', null, 'Your rooms'),
    h('div.dash-actions', null,
      action([nameRow, templateRow], 'Create room', '.primary', () => api('POST', 'rooms', { name: name.value, template: template.value })),
      action(codeRow, 'Join room', '', () => api('POST', 'join', { code: code.value }))),
    list)

  const load = async () => {
    try {
      const { rooms } = await api('GET', 'rooms')
      if (!rooms.length) return list.replaceChildren(empty('FolderPlus', 'No rooms yet', 'Create one above, or join with an invite link.'))
      const row = room => {
        const mine = room.role === 'owner'
        return h('li', null,
          h('a.room-link', { href: `/room/${room.id}` },
            h('strong', null, room.name),
            h('span.muted', null, `${mine ? 'Owned by you' : `Owner: ${room.owner}`} · ${room.members} ${room.members === 1 ? 'member' : 'members'} · edited ${ago(room.updated)}`)),
          room.locked ? h('span.badge', null, icon('Lock', 12), 'Locked') : null,
          h('span.badge', null, room.role),
          button(mine ? `Delete ${room.name}` : `Leave ${room.name}`, {
            iconOnly: true, kind: 'ghost', icon: mine ? 'Trash2' : 'LogOut',
            onclick: async () => {
              const ok = await ask(mine ? 'Delete room' : 'Leave room', { message: mine ? `Delete “${room.name}” with all its files and history? This cannot be undone.` : `Leave “${room.name}”?`, confirm: mine ? 'Delete room' : 'Leave', danger: true })
              if (!ok) return
              try {
                await api(mine ? 'DELETE' : 'POST', mine ? `rooms/${room.id}` : `rooms/${room.id}/leave`)
                load()
              } catch (error) { toast(error.message, 'err') }
            },
          }))
      }
      list.replaceChildren(
        h('h2', null, 'Recent'),
        h('ul.cards', null, rooms.slice(0, 3).map(r => h('li', null, h('a.panel.card', { href: `/room/${r.id}` }, h('strong', null, r.name), h('span.muted', null, `Opened ${ago(r.seen)}`))))),
        h('h2', null, 'All rooms'),
        h('ul.rooms.panel', null, rooms.map(row)))
    } catch (error) {
      list.replaceChildren(errorState(error.message, load))
    }
  }
  await load()
}

export async function invite (context, code) {
  page(context, 'center', loading('Joining room'))
  try {
    const { id } = await api('POST', 'join', { code })
    await context.app.go(`/room/${id}`, true)
  } catch (error) {
    page(context, 'center', h('div.panel.auth', null, h('h1', null, 'Cannot join'), h('p.muted', null, error.message), h('a.btn', { href: '/dashboard' }, 'Go to your rooms')))
  }
}

// ---------- Settings ----------
export async function settings (context) {
  page(context, 'narrow', loading())
  const { colors } = await api('GET', 'colors')
  if (context.stale()) return
  const user = context.app.user
  const prefs = { fontSize: 14, tabSize: 2, minimap: true, wordWrap: false, pointers: true, ...user.settings, theme: theme() }
  let color = user.color
  const save = async body => {
    context.app.user = (await api('PATCH', 'me', body)).user
    toast('Saved')
  }
  const submit = run => async event => {
    event.preventDefault()
    try { await run(event.target) } catch (error) { toast(error.message, 'err') }
  }
  const [nameRow, name] = field('Display name', { value: user.name, required: true, maxlength: 32 })
  const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Cursor colour' }, colors.map(c => {
    const el = h('button.swatch', { type: 'button', role: 'radio', 'aria-label': `Colour ${c}`, 'aria-checked': String(c === color) }, c === color && icon('Check'))
    el.style.background = c
    el.onclick = () => {
      color = c
      for (const s of swatches.children) {
        s.setAttribute('aria-checked', String(s === el))
        s.replaceChildren(...(s === el ? [icon('Check')] : []))
      }
    }
    return el
  }))
  const select = (label, key, options) => {
    const el = h('select', { value: String(prefs[key]) }, options.map(([v, l]) => h('option', { value: v }, l)))
    return [h('label.field', null, h('span', null, label), el), el]
  }
  const [themeRow, themeSel] = select('Theme', 'theme', [['dark', 'Dark'], ['light', 'Light']])
  const [fontRow, fontSel] = select('Editor font size', 'fontSize', [12, 13, 14, 16, 18].map(n => [n, `${n} px`]))
  const [tabRow, tabSel] = select('Tab size', 'tabSize', [2, 4, 8].map(n => [n, `${n} spaces`]))
  const check = (label, key) => {
    const el = h('input', { type: 'checkbox', checked: prefs[key] })
    return [h('label.check', null, el, h('span', null, label)), el]
  }
  const [mapRow, map] = check('Show minimap', 'minimap')
  const [wrapRow, wrap] = check('Wrap long lines', 'wordWrap')
  const [ptrRow, ptr] = check('Show other people’s mouse pointers', 'pointers')
  const [curRow, current] = field('Current password', { type: 'password', required: true, autocomplete: 'current-password' })
  const [newRow, fresh] = field('New password', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })

  page(context, 'narrow',
    h('h1', null, 'Settings'),
    h('form.panel.stack', { onsubmit: submit(() => save({ name: name.value, color })) },
      h('h2', null, 'Profile'), h('div.row', null, avatar(user, '.large'), h('p.muted', null, `Signed in as ${user.email}`)), nameRow,
      h('div.field', null, h('span', null, 'Cursor colour'), swatches), h('div.row.end', null, h('button.btn.primary', { type: 'submit' }, 'Save profile'))),
    h('form.panel.stack', {
      onsubmit: submit(async () => {
        setTheme(themeSel.value)
        await save({ settings: { theme: themeSel.value, fontSize: Number(fontSel.value), tabSize: Number(tabSel.value), minimap: map.checked, wordWrap: wrap.checked, pointers: ptr.checked } })
      }),
    }, h('h2', null, 'Editor'), h('div.row.wrap', null, themeRow, fontRow, tabRow), mapRow, wrapRow, ptrRow, h('div.row.end', null, h('button.btn', { type: 'submit' }, 'Save preferences'))),
    h('form.panel.stack', {
      onsubmit: submit(async form => {
        await api('POST', 'password', { current: current.value, password: fresh.value })
        form.reset()
        toast('Password changed. Other devices were signed out.')
      }),
    }, h('h2', null, 'Password'), curRow, newRow, h('div.row.end', null, h('button.btn', { type: 'submit' }, 'Change password'))))
}

export function notFound (context) {
  page(context, 'center', h('div.state', null, h('p.code', null, '404'), h('h1', null, 'Page not found'), h('p', null, 'The address may be mistyped, or the page was removed.'), h('a.btn.primary', { href: '/' }, 'Go to the homepage')))
}
