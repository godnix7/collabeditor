// Source control: the room's git repository, shared by everyone in the room.
import { ago, ask, button, empty, errorState, h, icon, loading, menu, modal, toast } from '../ui.js'

const LABEL = { A: 'Added', M: 'Modified', D: 'Deleted', U: 'Untracked' }

export function scmView (room, host) {
  const body = h('div.panel-scroll.flush')
  const head = h('div.panel-head', null, h('h2', null, 'Source control'),
    h('div.row', null, button('Refresh', { icon: 'RefreshCw', iconOnly: true, kind: 'ghost', onclick: () => refresh() })))
  host.append(head, body)
  let state = null
  let history = []
  let busy = false
  let message = '' // kept across redraws

  const git = (op, args = {}) => room.request({ t: 'git', op, ...args })

  async function run (op, args, done) {
    if (busy) return
    busy = true
    draw()
    try {
      const result = await git(op, args)
      if (result && 'ready' in result) state = result
      done?.(result)
      if (['init', 'commit', 'branch', 'checkout', 'clone'].includes(op)) history = await git('log')
    } catch (error) {
      toast(error.message, 'err')
    }
    busy = false
    draw()
  }

  async function refresh () {
    if (!host.isConnected || host.closest('[hidden]')) return
    try {
      state = await git('status')
      history = state.ready ? await git('log') : []
    } catch (error) {
      body.replaceChildren(errorState(error.message, refresh))
      return
    }
    draw()
  }

  // Shows a file's change in Monaco's diff view.
  function diff (title, before, after, path) {
    const { monaco } = room.editor
    const box = h('div.diff')
    let editor, a, b
    modal(title, [h('p.muted', null, 'Left: last commit. Right: changes.'), box], { wide: true, onClose: () => { editor.dispose(); a.dispose(); b.dispose() } })
    editor = monaco.editor.createDiffEditor(box, { readOnly: true, automaticLayout: true, renderSideBySide: innerWidth > 720, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false })
    const language = monaco.languages.getLanguages().find(l => l.extensions?.includes(`.${path.split('.').pop()}`))?.id
    a = monaco.editor.createModel(before, language)
    b = monaco.editor.createModel(after, language)
    editor.setModel({ original: a, modified: b })
  }

  async function showCommit (c) {
    try {
      const commit = await git('show', { oid: c.oid })
      if (!commit.files.length) return toast('This commit changes no files.')
      if (commit.files.length === 1) return diff(`${c.short} ${c.message}`, commit.files[0].before, commit.files[0].after, commit.files[0].path)
      const list = h('ul.quick', null, commit.files.map(f => h('li', null, h('button', { type: 'button', onclick: () => { close(); diff(`${c.short} ${f.path}`, f.before, f.after, f.path) } }, icon('File', 14), h('span', null, f.path)))))
      const close = modal(`${c.short} ${c.message}`, [h('p.muted', null, `${commit.author}, ${ago(commit.time)}. Choose a file to see its changes.`), list])
    } catch (error) { toast(error.message, 'err') }
  }

  function row (change, staged) {
    const status = staged ? change.staged : change.unstaged
    const path = change.path
    return h('li.change', null,
      h('button.change-name', { type: 'button', title: `${path} (${LABEL[status]}). Show changes.`, onclick: async () => { try { const d = await git('diff', { path }); diff(path, d.before, d.after, path) } catch (error) { toast(error.message, 'err') } } },
        icon('File', 14), h('span.name', null, path.split('/').pop()), h('span.dir', null, path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')),
      room.canEdit() && (staged
        ? button(`Unstage ${path}`, { icon: 'Minus', iconOnly: true, kind: 'ghost', onclick: () => run('unstage', { paths: [path] }) })
        : [button(`Discard changes to ${path}`, { icon: 'Undo2', iconOnly: true, kind: 'ghost', onclick: () => discard([path]) }),
            button(`Stage ${path}`, { icon: 'Plus', iconOnly: true, kind: 'ghost', onclick: () => run('stage', { paths: [path] }) })]),
      h(`span.status.s-${status}`, { title: LABEL[status] }, status))
  }

  async function discard (paths) {
    const ok = await ask('Discard changes', { message: `Put ${paths.length === 1 ? paths[0] : `${paths.length} files`} back to the last commit for everyone? New files are deleted. A version is saved first in History.`, confirm: 'Discard', danger: true })
    if (ok) run('discard', { paths })
  }

  function draw () {
    if (!state) return body.replaceChildren(loading('Reading repository'))
    if (!state.ready) {
      const url = h('input', { placeholder: 'https://github.com/user/repo.git', 'aria-label': 'Repository address', type: 'url' })
      return body.replaceChildren(h('div.scm-empty', null,
        empty('GitBranch', 'No repository yet', 'Track this room’s project with git: commits, branches and history are shared by everyone here.'),
        room.canEdit()
          ? [button('Initialize repository', { kind: 'primary', icon: 'GitBranchPlus', disabled: busy, onclick: () => run('init') }),
              h('form.stack.tight', { onsubmit: async e => { e.preventDefault(); if (await ask('Clone repository', { message: 'Cloning replaces the files in this room with the repository’s. A version is saved first in History.', confirm: 'Clone' })) run('clone', { url: url.value }, r => r?.skipped && toast(`${r.skipped} binary or unsupported files were left out of the editor.`)) } },
                h('label.field', null, h('span', null, 'Or clone a public repository'), url), h('button.btn', { type: 'submit', disabled: busy }, busy ? 'Working' : 'Clone'))]
          : h('p.muted', null, 'An editor can set one up.')))
    }
    const staged = state.changes.filter(c => c.staged)
    const unstaged = state.changes.filter(c => c.unstaged)
    const box = h('textarea', { rows: 3, placeholder: `Message (Ctrl+Enter to commit on ${state.branch})`, 'aria-label': 'Commit message', value: message, oninput: e => { message = e.target.value }, onkeydown: e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit() } } })
    const commit = () => run('commit', { message }, () => { message = ''; toast('Committed.') })
    const section = (title, items, staged, action) => h('section.scm-section', null,
      h('div.section-head', null, h('h3', null, `${title} `, h('span.count', null, String(items.length))), room.canEdit() && items.length ? action : null),
      items.length ? h('ul', null, items.map(c => row(c, staged))) : h('p.muted.small', null, staged ? 'Nothing staged.' : 'No changes.'))
    body.replaceChildren(
      h('div.branch-row', null,
        button(`Branch: ${state.branch}`, { icon: 'GitBranch', class: 'branch-btn', title: 'Switch or create a branch', onclick: e => branchMenu(e.currentTarget) }),
        h('span.muted', null, state.head ? state.head : 'no commits')),
      room.canEdit() && h('div.commit-box', null, box, h('button.btn.primary', { type: 'button', disabled: busy || !staged.length, onclick: commit }, icon('Check'), h('span', null, busy ? 'Working' : 'Commit'))),
      section('Staged changes', staged, true, button('Unstage all', { icon: 'Minus', iconOnly: true, kind: 'ghost', onclick: () => run('unstage', { paths: staged.map(c => c.path) }) })),
      section('Changes', unstaged, false, button('Stage all', { icon: 'Plus', iconOnly: true, kind: 'ghost', onclick: () => run('stage', { paths: unstaged.map(c => c.path) }) })),
      h('section.scm-section', null, h('div.section-head', null, h('h3', null, 'History ', h('span.count', null, String(history.length)))),
        history.length ? h('ol.commits', null, history.map(c => h('li', null, h('button.commit', { type: 'button', onclick: () => showCommit(c) },
          h('span.msg', null, c.message.split('\n')[0]), h('span.muted', null, `${c.short} · ${c.author} · ${ago(c.time)}`)))))
          : h('p.muted.small', null, 'No commits yet.')))
  }

  function branchMenu (anchor) {
    menu(anchor, [
      ...state.branches.map(b => ({ label: b === state.branch ? `${b} (current)` : b, icon: 'GitBranch', run: () => b !== state.branch && run('checkout', { name: b }, () => toast(`Switched to ${b}.`)) })),
      room.canEdit() && { label: 'Create new branch', icon: 'Plus', run: async () => { const name = await ask('New branch', { input: '', confirm: 'Create and switch' }); if (name) run('branch', { name }, () => toast(`Created and switched to ${name}.`)) } },
    ])
  }

  let timer = 0
  return {
    refresh,
    // Someone changed the repository, or the files changed while the panel is open.
    changed: () => { clearTimeout(timer); timer = setTimeout(refresh, 800) },
  }
}
