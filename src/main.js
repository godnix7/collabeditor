// Router and session. Pages live in pages.js; the room screen is loaded only when needed.
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import './styles.css'
import * as pages from './pages.js'
import { api, errorState, loading, setTheme } from './ui.js'

const root = document.getElementById('root')
const app = { user: null, cleanup: null, go }
setTheme(localStorage.getItem('theme') || 'dark')

const routes = [
  [/^\/$/, pages.home, 'Real-time collaborative code editor'],
  [/^\/signup$/, pages.signup, 'Sign up', 'guest'],
  [/^\/login$/, pages.login, 'Log in', 'guest'],
  [/^\/forgot$/, pages.forgot, 'Forgot password'],
  [/^\/reset$/, pages.reset, 'Reset password'],
  [/^\/dashboard$/, pages.dashboard, 'Your rooms', 'user'],
  [/^\/settings$/, pages.settings, 'Settings', 'user'],
  [/^\/invite\/([\w-]+)$/, pages.invite, 'Join room', 'user'],
  [/^\/room\/([a-f0-9]+)$/, room, 'Room', 'user'],
]

async function room (context, id) {
  context.root.replaceChildren(loading('Opening room'))
  if (!document.querySelector('link[data-room]')) {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/assets/room.css' })
    link.dataset.room = ''
    const styled = new Promise(resolve => { link.onload = link.onerror = resolve })
    document.head.append(link)
    await styled
  }
  const entry = '/assets/room.js' // not a literal import, so the bundler leaves it alone
  const { openRoom } = await import(entry)
  return context.stale() ? undefined : openRoom(context, id)
}

let visit = 0
async function render () {
  const current = ++visit
  app.cleanup?.()
  app.cleanup = null
  document.querySelectorAll('dialog, .menu').forEach(el => el.remove())
  let page = pages.notFound
  let title = 'Page not found'
  let access
  let param
  for (const [pattern, fn, name, need] of routes) {
    const match = pattern.exec(location.pathname)
    if (match) { [page, title, access, param] = [fn, name, need, match[1]]; break }
  }
  if (access === 'user' && !app.user) return go(`/login?next=${encodeURIComponent(location.pathname)}`, true)
  if (access === 'guest' && app.user) return go('/dashboard', true)
  document.title = `${title} - CodeRoom`
  scrollTo(0, 0)
  try {
    const cleanup = await page({ app, root, stale: () => current !== visit }, param)
    if (current !== visit) cleanup?.()
    else app.cleanup = cleanup
  } catch (error) {
    console.error(error)
    if (current === visit) root.replaceChildren(errorState(error.message, render))
  }
}

function go (path, replace) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
  return render()
}

// Monaco rejects its own pending work with "Canceled" when a file is closed. It is not a fault.
addEventListener('unhandledrejection', event => { if (event.reason?.name === 'Canceled') event.preventDefault() })
addEventListener('popstate', render)
addEventListener('click', event => {
  const link = event.target.closest?.('a[href^="/"]')
  if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || link.target) return
  event.preventDefault()
  go(link.getAttribute('href'))
})

async function boot () {
  try {
    app.user = (await api('GET', 'me')).user
    if (app.user?.settings.theme) setTheme(app.user.settings.theme)
    await render()
  } catch (error) {
    root.replaceChildren(errorState(error.message, boot))
  }
}
boot()
