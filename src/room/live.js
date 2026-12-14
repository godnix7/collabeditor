// Live mouse pointers and WebRTC voice. Both travel over the room channel.
import { h, toast } from '../ui.js'

// A pointer is sent as "where in which region", not raw pixels, so it lands on the same thing on
// screens of different sizes. Over code it is sent as line and column.
export function pointers (room, root) {
  const layer = h('div.pointer-layer', { 'aria-hidden': 'true' })
  document.body.append(layer)
  const shown = new Map() // cid -> {el, x, y, tx, ty, msg, seen}
  const enabled = room.user.settings.pointers !== false
  let lastSent = 0
  let pending = null
  let timer = null

  const where = (x, y) => {
    const region = document.elementFromPoint(x, y)?.closest('[data-area]')
    if (!region) return null
    const box = region.getBoundingClientRect()
    const msg = { t: 'ptr', area: region.dataset.area, fx: (x - box.left) / box.width, fy: (y - box.top) / box.height }
    const under = document.elementFromPoint(x, y)
    const editor = room.editor?.editors().find(e => e.getModel() && e.getDomNode()?.contains(under))
    if (editor && msg.area.startsWith('editor-')) {
      const rect = editor.getDomNode().getBoundingClientRect()
      const layout = editor.getLayoutInfo()
      const { lineHeight, charWidth } = metrics(editor)
      msg.file = room.editor.fileOf(editor)
      msg.line = (y - rect.top + editor.getScrollTop()) / lineHeight
      msg.col = (x - rect.left - layout.contentLeft + editor.getScrollLeft()) / charWidth
    }
    return msg
  }

  const metrics = editor => {
    const font = editor.getOption(room.editor.monaco.editor.EditorOption.fontInfo)
    return { lineHeight: font.lineHeight, charWidth: font.typicalHalfwidthCharacterWidth }
  }

  const flush = () => {
    timer = null
    if (!pending) return
    const msg = where(pending[0], pending[1])
    pending = null
    lastSent = performance.now()
    room.send(msg ?? { t: 'ptr', gone: true })
  }
  const move = e => {
    if (e.pointerType === 'touch') return
    pending = [e.clientX, e.clientY]
    timer ??= setTimeout(flush, Math.max(0, 33 - (performance.now() - lastSent))) // about 30 per second
  }
  const leave = () => { pending = null; clearTimeout(timer); timer = null; room.send({ t: 'ptr', gone: true }) }
  addEventListener('pointermove', move, true)
  document.documentElement.addEventListener('pointerleave', leave)
  addEventListener('blur', leave)

  const target = msg => {
    // Over code: the same line and column, in whichever of my editors shows that file.
    const editor = msg.file && room.editor?.editorFor(msg.file)
    if (editor) {
      const dom = editor.getDomNode().getBoundingClientRect()
      const { lineHeight, charWidth } = metrics(editor)
      const x = dom.left + editor.getLayoutInfo().contentLeft + msg.col * charWidth - editor.getScrollLeft()
      const y = dom.top + msg.line * lineHeight - editor.getScrollTop()
      return x >= dom.left && x <= dom.right && y >= dom.top && y <= dom.bottom ? [x, y] : null
    }
    const box = root.querySelector(`[data-area="${msg.area}"]`)?.getBoundingClientRect()
    return box?.width ? [box.left + msg.fx * box.width, box.top + msg.fy * box.height] : null
  }

  let frame = 0
  const draw = () => {
    frame = 0
    let moving = false
    for (const p of shown.values()) {
      const to = target(p.msg)
      p.el.hidden = !to
      if (!to) continue
      p.x += (to[0] - p.x) * 0.35
      p.y += (to[1] - p.y) * 0.35
      if (Math.abs(to[0] - p.x) + Math.abs(to[1] - p.y) > 0.5) moving = true
      else [p.x, p.y] = to
      p.el.style.transform = `translate(${p.x}px, ${p.y}px)`
    }
    if (moving) frame = requestAnimationFrame(draw)
  }

  const drop = cid => { shown.get(cid)?.el.remove(); shown.delete(cid) }

  return {
    receive (msg) {
      const peer = room.peers.find(p => p.cid === msg.from)
      if (msg.gone || !peer || !enabled) return drop(msg.from)
      let p = shown.get(msg.from)
      if (!p) {
        const label = h('span', null, peer.name)
        label.style.background = peer.color
        const el = h('div.pointer', { 'data-user': peer.name })
        el.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M1 1l5.5 13 2-5.5 5.5-2z" stroke="#fff" stroke-width="1"/></svg>' // constant markup
        el.querySelector('path').setAttribute('fill', peer.color)
        el.append(label)
        layer.append(el)
        const to = target(msg) ?? [0, 0]
        shown.set(msg.from, p = { el, x: to[0], y: to[1] })
      }
      p.msg = msg
      frame ||= requestAnimationFrame(draw)
    },
    redraw () { frame ||= requestAnimationFrame(draw) },
    keep (peers) { for (const cid of shown.keys()) if (!peers.some(p => p.cid === cid)) drop(cid) },
    destroy () {
      removeEventListener('pointermove', move, true)
      document.documentElement.removeEventListener('pointerleave', leave)
      removeEventListener('blur', leave)
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      layer.remove()
    },
  }
}

// Voice is a mesh: every participant connects to every other one. Fine for a study group.
export function voiceChat (room, onChange) {
  const connections = new Map() // cid -> {pc, audio, queued}
  let stream = null

  const drop = cid => {
    const c = connections.get(cid)
    if (!c) return
    c.pc.close()
    c.audio.remove()
    connections.delete(cid)
  }

  function connection (cid) {
    let c = connections.get(cid)
    if (c) return c
    const pc = new RTCPeerConnection({ iceServers: room.ice })
    const audio = h('audio', { autoplay: true })
    document.body.append(audio)
    for (const track of stream.getTracks()) pc.addTrack(track, stream)
    pc.ontrack = e => { audio.srcObject = e.streams[0] }
    pc.onicecandidate = e => e.candidate && room.send({ t: 'signal', to: cid, data: { candidate: e.candidate } })
    connections.set(cid, c = { pc, audio, queued: [] })
    return c
  }

  async function offer (cid) {
    const { pc } = connection(cid)
    await pc.setLocalDescription(await pc.createOffer())
    room.send({ t: 'signal', to: cid, data: { description: pc.localDescription } })
  }

  function leave () {
    if (!stream) return
    for (const cid of [...connections.keys()]) drop(cid)
    stream.getTracks().forEach(t => t.stop())
    stream = null
    voice.muted = false
    room.send({ t: 'voice', on: false })
    onChange()
  }

  const voice = {
    get on () { return !!stream },
    muted: false,
    async toggle () {
      if (stream) return leave()
      if (!navigator.mediaDevices?.getUserMedia) return toast('Voice needs a secure address: use localhost or HTTPS (see README).', 'err')
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        return toast('The microphone could not be opened. Check the browser permission.', 'err')
      }
      const others = room.peers.filter(p => p.voice && p.cid !== room.cid)
      room.send({ t: 'voice', on: true })
      // The newcomer calls everyone already there.
      for (const p of others) offer(p.cid).catch(console.error)
      onChange()
    },
    mute () {
      voice.muted = !voice.muted
      stream?.getAudioTracks().forEach(t => { t.enabled = !voice.muted })
      onChange()
    },
    async signal ({ from, data }) {
      if (!stream) return
      try {
        const c = connection(from)
        if (data.description) {
          await c.pc.setRemoteDescription(data.description)
          for (const candidate of c.queued.splice(0)) await c.pc.addIceCandidate(candidate)
          if (data.description.type === 'offer') {
            await c.pc.setLocalDescription(await c.pc.createAnswer())
            room.send({ t: 'signal', to: from, data: { description: c.pc.localDescription } })
          }
        } else if (data.candidate) {
          if (c.pc.remoteDescription) await c.pc.addIceCandidate(data.candidate)
          else c.queued.push(data.candidate)
        }
      } catch (error) {
        console.error('voice signal failed', error)
      }
    },
    keep (peers) { for (const cid of connections.keys()) if (!peers.some(p => p.cid === cid && p.voice)) drop(cid) },
    // After the channel reconnects the ids are new, so calls start over.
    reset () { leave() },
    destroy: leave,
  }
  return voice
}
