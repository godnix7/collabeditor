// Small DOM helpers shared by every page. Text always goes in as text nodes, never as HTML.
import { createElement, icons } from 'lucide'

export function h (tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.')
  const el = document.createElement(name || 'div')
  if (classes.length) el.className = classes.join(' ')
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === false || value == null) continue
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value)
    else if (key === 'class') el.className += ` ${value}`
    else if (key === 'value') el.value = value
    else if (key === 'checked' || key === 'disabled' || key === 'hidden') el[key] = !!value
    else el.setAttribute(key, value === true ? '' : value)
  }
  el.append(...children.flat(Infinity).filter(c => c != null && c !== false && c !== ''))
  if (name === 'select' && attrs?.value !== undefined) el.value = attrs.value
  return el
}

export const icon = (name, size = 16) => createElement(icons[name], { width: size, height: size, 'stroke-width': 1.75, 'aria-hidden': 'true' })

export const button = (label, { icon: name, kind = '', title, iconOnly, ...attrs } = {}) =>
  h(`button.btn${kind ? '.' + kind : ''}${iconOnly ? '.icon' : ''}`, { type: 'button', title: title ?? (iconOnly ? label : null), 'aria-label': iconOnly ? label : null, ...attrs },
    name && icon(name), !iconOnly && h('span', null, label))

export const logo = () => h('a.logo', { href: '/', 'aria-label': 'CodeRoom home' }, icon('CodeXml', 20), h('span', null, 'CodeRoom'))

export async function api (method, route, body) {
  const bare = method === 'GET' || method === 'DELETE'
  const res = await fetch(`/api/${route}`, {
    method,
    headers: bare ? {} : { 'Content-Type': 'application/json' },
    body: bare ? undefined : JSON.stringify(body ?? {}),
  }).catch(() => { throw new Error('Cannot reach the server. Check your connection.') })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status })
  return data
}

export function toast (message, kind = '') {
  let box = document.querySelector('.toasts')
  if (!box) document.body.append(box = h('div.toasts', { role: 'status', 'aria-live': 'polite' }))
  const el = h(`div.toast${kind ? '.' + kind : ''}`, null, icon(kind === 'err' ? 'CircleAlert' : 'Info'), h('span', null, message))
  box.append(el)
  setTimeout(() => el.remove(), 5000)
}

// Native <dialog>: focus trapping and Escape come with it.
export function modal (title, body, { actions = [], wide, onClose } = {}) {
  const dialog = h(`dialog.modal${wide ? '.wide' : ''}`, { 'aria-label': title })
  const close = () => dialog.close()
  dialog.addEventListener('close', () => { dialog.remove(); onClose?.() })
  dialog.append(
    h('header', null, h('h2', null, title), button('Close', { icon: 'X', iconOnly: true, kind: 'ghost', onclick: close })),
    h('div.modal-body', null, body),
    actions.length ? h('footer', null, actions) : '')
  document.body.append(dialog)
  dialog.showModal()
  return close
}

// Resolves to the entered text (or true for a confirmation), null when dismissed.
export function ask (title, { message, input, confirm = 'OK', danger } = {}) {
  return new Promise(resolve => {
    const field = input === undefined ? null : h('input', { value: input, maxlength: 120, 'aria-label': title })
    let result = null
    let close
    const form = h('form.stack', { onsubmit: e => { e.preventDefault(); result = field ? field.value.trim() || null : true; close() } },
      message && h('p.muted', null, message), field,
      h('div.row.end', null, button('Cancel', { onclick: () => close() }), h(`button.btn.${danger ? 'danger' : 'primary'}`, { type: 'submit' }, confirm)))
    close = modal(title, form, { onClose: () => resolve(result) })
    field?.select()
  })
}

export function menu (anchor, items) {
  document.querySelector('.menu')?.remove()
  const el = h('div.menu', { role: 'menu' }, items.filter(Boolean).map(item =>
    h(`button${item.danger ? '.danger' : ''}`, { type: 'button', role: 'menuitem', onclick: () => { off(); item.run() } }, item.icon && icon(item.icon), h('span', null, item.label))))
  const off = () => { el.remove(); removeEventListener('pointerdown', outside, true); removeEventListener('keydown', key) }
  const outside = e => { if (!el.contains(e.target)) off() }
  const key = e => {
    if (e.key === 'Escape') { off(); anchor.focus() }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const all = [...el.querySelectorAll('button')]
      all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
    }
  }
  ;(anchor.closest('dialog') ?? document.body).append(el)
  const r = anchor.getBoundingClientRect()
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`
  el.style.top = `${r.bottom + el.offsetHeight + 8 > innerHeight ? Math.max(8, r.top - el.offsetHeight - 4) : r.bottom + 4}px`
  addEventListener('pointerdown', outside, true)
  addEventListener('keydown', key)
  el.querySelector('button')?.focus()
}

export const loading = (text = 'Loading') => h('div.state', { role: 'status' }, h('span.spinner'), h('p', null, text))
export const empty = (iconName, title, hint, action) => h('div.state', null, icon(iconName, 20), h('h3', null, title), hint && h('p', null, hint), action)
export const errorState = (message, retry) => h('div.state.err', { role: 'alert' }, icon('CircleAlert', 20), h('p', null, message), retry && button('Try again', { onclick: retry }))

export const initials = name => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase()
export const avatar = (user, extra = '') => {
  const el = h(`span.avatar${extra}`, { title: user.name, role: 'img', 'aria-label': user.name }, initials(user.name))
  el.style.background = user.color
  return el
}

export const ago = ms => {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export const theme = () => document.documentElement.dataset.theme
export function setTheme (value) {
  document.documentElement.dataset.theme = value === 'light' ? 'light' : 'dark'
  localStorage.setItem('theme', document.documentElement.dataset.theme)
  dispatchEvent(new CustomEvent('themechange'))
}
export const themeButton = onToggle => {
  const el = button('Switch theme', { iconOnly: true, kind: 'ghost', icon: theme() === 'dark' ? 'Sun' : 'Moon' })
  el.onclick = () => {
    setTheme(theme() === 'dark' ? 'light' : 'dark')
    el.replaceChildren(icon(theme() === 'dark' ? 'Sun' : 'Moon'))
    onToggle?.(theme())
  }
  return el
}
