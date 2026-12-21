// Mock of the artifact runtime (window.claude). Injected by the mock server (server.mjs) as the page's first script.
// Matches the runtime contract (db, comments, sample, user in runtime contract 0.2.x).
// - window.claude has only use and is frozen. use() does not resolve during the first script execution, and resolves to null when unavailable.
// - Namespaces are frozen, and snapshot data() returns frozen values. Unchanged documents return the same object across deliveries.
// - Page writes (set, update, delete) immediately appear in local snapshots with hasPendingWrites: true, then are re-emitted with false once committed.
// - All errors are returned as { code, message } (sample may include text).
// Config comes from window.__ARTIFACT_MOCK_CONFIG__ (injected by the server). Shell operations (comment-mode writes) are called through window.__artifactMock.
(() => {
  const CFG = window.__ARTIFACT_MOCK_CONFIG__ || {}
  const BASE = CFG.base || '/__mock'
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const err = (code, message, extra) => Object.assign({ code, message }, extra || {})
  const rpc = async (fn, args = {}) => {
    const r = await fetch(BASE + '/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args }) })
    const j = await r.json()
    if (j.error) throw j.error
    return j.value
  }
  const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) freeze(v) } return o }
  const plain = v => JSON.parse(JSON.stringify(v))

  // ---- Receive events (DB changes and streaming sample text) ----
  let es = null
  let ready = null
  const sampleCalls = new Map()
  function openEvents () {
    if (es) return ready
    es = new EventSource(BASE + '/events')
    ready = new Promise(resolve => es.addEventListener('dump', e => {
      store.clear()
      for (const d of JSON.parse(e.data)) store.set(d.path, d)
      resolve()
      refreshAll()
    }))
    es.addEventListener('change', e => {
      for (const c of JSON.parse(e.data)) {
        if (c.data) store.set(c.path, c)
        else store.delete(c.path)
      }
      refreshAll()
    })
    es.addEventListener('sample', e => {
      const m = JSON.parse(e.data)
      const call = sampleCalls.get(m.id)
      if (call) call.onEvent(m)
    })
    es.addEventListener('reload', () => location.reload())
    return ready
  }

  // ---- db ----
  const SEG = /^[A-Za-z0-9_\-.~:@+]+$/
  function checkPath (path, want) {
    if (typeof path !== 'string') throw new TypeError('path must be a string')
    const segs = path.split('/')
    for (const s of segs) {
      if (!SEG.test(s) || s === '.' || s === '..') throw new TypeError(`invalid path segment: "${s}" (${path})`)
      if (new TextEncoder().encode(s).length > 200) throw new TypeError('path segment exceeds 200 bytes: ' + path)
    }
    if (segs.length > 16 || new TextEncoder().encode(path).length > 1000) throw new TypeError('path is too long: ' + path)
    const even = segs.length % 2 === 0
    if (want === 'doc' && !even) throw new TypeError(`document path must have an even number of segments (${segs.length}): ${path}`)
    if (want === 'collection' && even) throw new TypeError(`collection path must have an odd number of segments (${segs.length}): ${path}`)
    return path
  }
  const parentOf = p => p.split('/').slice(0, -1).join('/')
  const store = new Map()     // Documents committed on the server: path -> { path, data, version }
  const pending = new Map()   // Pending writes from this page: path -> { data | null, seq }
  let writeSeq = 0
  // Document snapshot. Returns the same object while content is unchanged.
  const snapCache = new Map()
  function docSnap (path) {
    const p = pending.get(path)
    const s = store.get(path)
    const data = p ? p.data : s ? s.data : null
    const key = p ? 'p' + p.seq : s ? 'v' + s.version : 'none'
    const hit = snapCache.get(path)
    if (hit && hit.key === key) return hit.snap
    const body = data ? freeze(structuredClone(data)) : undefined
    const snap = Object.freeze({ id: path.split('/').pop(), exists: !!data, data: () => body, metadata: Object.freeze({ fromCache: false, hasPendingWrites: !!p }) })
    snapCache.set(path, { key, snap })
    return snap
  }
  const allPaths = () => new Set([...store.keys(), ...pending.keys()])
  const getField = (o, f) => f.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o)
  const OPS = {
    '==': (a, b) => JSON.stringify(a) === JSON.stringify(b),
    '!=': (a, b) => JSON.stringify(a) !== JSON.stringify(b),
    '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
    in: (a, b) => b.some(x => JSON.stringify(x) === JSON.stringify(a)),
    'not-in': (a, b) => !b.some(x => JSON.stringify(x) === JSON.stringify(a)),
    'array-contains': (a, b) => Array.isArray(a) && a.some(x => JSON.stringify(x) === JSON.stringify(b))
  }
  function runQuery (q) {
    let snaps = [...allPaths()].filter(p => parentOf(p) === q.col).sort().map(docSnap).filter(s => s.exists)
    for (const [f, op, v] of q.filters) snaps = snaps.filter(s => { const x = getField(s.data(), f); return x !== undefined && OPS[op](x, v) })
    if (q.order) {
      const [f, dir] = q.order
      snaps = snaps.slice().sort((a, b) => {
        const x = getField(a.data(), f); const y = getField(b.data(), f)
        if (x === undefined && y === undefined) return 0
        if (x === undefined) return 1
        if (y === undefined) return -1
        return (x < y ? -1 : x > y ? 1 : 0) * (dir === 'desc' ? -1 : 1)
      })
    }
    if (q.lim) snaps = snaps.slice(0, q.lim)
    return snaps
  }
  const listeners = new Set()
  function querySnap (l, fromCache) {
    const docs = fromCache ? [] : runQuery(l.q)
    const before = l.last || []
    const changes = []
    docs.forEach((d, i) => {
      const j = before.findIndex(b => b.id === d.id)
      if (j < 0) changes.push({ type: 'added', doc: d, oldIndex: -1, newIndex: i })
      else if (before[j] !== d) changes.push({ type: 'modified', doc: d, oldIndex: j, newIndex: i })
    })
    before.forEach((b, j) => { if (!docs.some(d => d.id === b.id)) changes.push({ type: 'removed', doc: b, oldIndex: j, newIndex: -1 }) })
    const same = !fromCache && l.delivered && !changes.length && l.lastFromCache === false && l.lastPending === docs.some(d => d.metadata.hasPendingWrites)
    if (same) return null
    l.last = docs
    l.lastFromCache = !!fromCache
    l.lastPending = docs.some(d => d.metadata.hasPendingWrites)
    const frozenChanges = Object.freeze(changes.map(c => Object.freeze(c)))
    return Object.freeze({ docs: Object.freeze(docs), size: docs.length, empty: !docs.length, docChanges: () => frozenChanges, metadata: Object.freeze({ fromCache: !!fromCache, hasPendingWrites: l.lastPending }) })
  }
  function deliver (l, fromCache) {
    if (l.dead) return
    let snap
    if (l.kind === 'doc') {
      const d = docSnap(l.path)
      if (l.delivered && d === l.last) return
      l.last = d
      snap = d
    } else {
      snap = querySnap(l, fromCache)
      if (!snap) return
    }
    l.delivered = true
    try { l.next(snap) } catch (e) { console.error(e) }
  }
  function refreshAll () { for (const l of listeners) if (l.live) deliver(l) }
  function listen (l) {
    listeners.add(l)
    const unsub = () => { l.dead = true; listeners.delete(l) }
    openEvents()
    rpc('db.listen', { path: l.kind === 'doc' ? l.path : l.q.col })
      .then(async () => {
        if (CFG.cachedFirst && l.kind !== 'doc') setTimeout(() => deliver(l, true), 0)
        await ready
        setTimeout(() => { l.live = true; deliver(l) }, 0)
      })
      .catch(e => { if (l.dead) return; unsub(); if (l.error) l.error(e); else reportError(e) })
    return unsub
  }
  async function write (path, op, data) {
    if (op !== 'delete' && (!data || typeof data !== 'object' || Array.isArray(data))) throw err('invalid_argument', 'document data must be an object')
    const body = op === 'delete' ? null : plain(data)
    const seq = ++writeSeq
    const cur = docSnap(path)
    if (op === 'update' && !cur.exists) throw err('invalid_argument', 'no document to update: ' + path)
    const merged = op === 'update' ? deepMerge(structuredClone(cur.data()), body) : body
    openEvents()
    pending.set(path, { data: merged, seq })
    refreshAll()
    try {
      await rpc('db.' + op, { path, data: body })
    } finally {
      if (pending.get(path)?.seq === seq) pending.delete(path)
      refreshAll()
    }
  }
  function deepMerge (a, b) {
    for (const [k, v] of Object.entries(b)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) a[k] = deepMerge(a[k], v)
      else a[k] = v
    }
    return a
  }
  const newId = () => { const b = crypto.getRandomValues(new Uint8Array(15)); return [...b].map(x => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[x % 62]).join('').slice(0, 20) }
  function docRef (path) {
    checkPath(path, 'doc')
    return Object.freeze({
      id: path.split('/').pop(),
      path,
      get: async () => { openEvents(); await rpc('db.get', { path }); await ready; return docSnap(path) },
      set: data => write(path, 'set', data),
      update: data => write(path, 'update', data),
      delete: () => write(path, 'delete'),
      acquire: opts => rpc('db.acquire', { path, ...plain(opts || {}) }),
      onSnapshot: (next, error) => listen({ kind: 'doc', path, next, error }),
      collection: sub => collRef(path + '/' + sub)
    })
  }
  function query (q) {
    return {
      where: (f, op, v) => {
        if (!OPS[op]) throw err('invalid_argument', 'unsupported operator: ' + op)
        if (q.filters.length >= 10) throw err('invalid_argument', 'at most 10 filters are allowed')
        return query({ ...q, filters: [...q.filters, [f, op, v]] })
      },
      orderBy: (f, dir = 'asc') => query({ ...q, order: [f, dir] }),
      limit: n => query({ ...q, lim: n }),
      get: async () => { openEvents(); await rpc('db.get', { path: q.col }); await ready; const l = { q }; return querySnap(l, false) },
      onSnapshot: (next, error) => listen({ kind: 'query', q, next, error })
    }
  }
  function collRef (path) {
    checkPath(path, 'collection')
    return Object.freeze({
      ...query({ col: path, filters: [], order: null, lim: 0 }),
      path,
      doc: id => docRef(path + '/' + (id ?? newId())),
      add: async data => { const r = docRef(path + '/' + newId()); await r.set(data); return r }
    })
  }
  const db = Object.freeze({ doc: docRef, collection: collRef })

  // ---- comments ----
  // anchorFor path is a CSS path that can trace back to the element, same as shell comment mode.
  function cssPath (el) {
    const parts = []
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (e.id) { parts.unshift('#' + CSS.escape(e.id)); break }
      const tag = e.tagName.toLowerCase()
      const sib = e.parentElement ? [...e.parentElement.children].filter(c => c.tagName === e.tagName) : []
      parts.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(e) + 1})` : tag)
    }
    return parts.join(' > ') || 'body'
  }
  function anchorOf (el) {
    const r = el.getBoundingClientRect()
    return { path: cssPath(el), x: Math.round(r.left + r.width / 2 + scrollX), y: Math.round(r.top + r.height / 2 + scrollY) }
  }
  function checkText (text) {
    if (typeof text !== 'string' || !text.trim()) throw err('invalid', 'text is empty')
    if (new TextEncoder().encode(text).length > 4096) throw err('invalid', 'text exceeds 4 KiB')
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) throw err('invalid', 'text contains control characters')
  }
  const sendListeners = []
  const commentsBase = {
    openComposer: async target => {
      const el = target?.element || target?.range?.startContainer?.parentElement
      if (!el) throw err('invalid', 'element or range is required')
      if (el.closest('[data-uncommentable]')) return { opened: false }
      return rpc('comments.openComposer', { anchor: anchorOf(el), quote: target.range ? String(target.range) : '' })
    },
    anchorFor: async el => anchorOf(el),
    create: async ({ anchor, text } = {}) => { checkText(text); return rpc('comments.create', { anchor, text }) },
    reply: async (threadId, text) => { checkText(text); return rpc('comments.reply', { threadId, text }) },
    sendToClaude: async target => { checkText(target?.text); if (!target.anchor && !target.threadId) throw err('invalid', 'anchor or threadId is required'); return rpc('comments.sendToClaude', plain(target)) },
    canSendToClaude: () => rpc('comments.canSendToClaude'),
    resolve: (threadId, resolved) => rpc('comments.resolve', { threadId, resolved }),
    delete: threadId => rpc('comments.delete', { threadId }),
    customAnchors: async () => { throw err('capability_removed', 'the mock does not have customAnchors') }
  }
  const comments = Object.freeze(CFG.onSendToClaude === false ? commentsBase : {
    ...commentsBase,
    onSendToClaude: listener => { sendListeners.push(listener); return () => { const i = sendListeners.indexOf(listener); if (i >= 0) sendListeners.splice(i, 1) } }
  })

  // ---- sample ----
  const sampleCache = new Map()
  function parseJson (text) {
    try { return JSON.parse(text) } catch {}
    const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/)
    if (fence) { try { return JSON.parse(fence[1]) } catch {} }
    const a = text.search(/[[{]/); const b = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'))
    if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)) } catch {} }
    throw err('invalid_json', 'no JSON in the answer', { text })
  }
  function validInput (input) {
    if (typeof input === 'string') return !!input.trim()
    return Array.isArray(input) && input.length && input[0]?.role === 'user' && input.at(-1)?.role === 'user' &&
      input.every(t => ['user', 'assistant'].includes(t?.role) && typeof t.content === 'string' && t.content)
  }
  function call (verb, input, opts = {}) {
    return new Promise((resolve, reject) => {
      if (opts === null || typeof opts !== 'object' || Array.isArray(opts) || opts instanceof AbortController) return reject(err('invalid_request', 'options must be an object (pass ctl.signal as signal)'))
      if (!validInput(input)) return reject(err('invalid_request', 'input must be a non-empty string or an array of messages starting and ending with a user message'))
      if (opts.signal && !(opts.signal instanceof AbortSignal)) return reject(err('invalid_request', 'signal must be an AbortSignal'))
      if (opts.onText && typeof opts.onText !== 'function') return reject(err('invalid_request', 'onText must be a function'))
      if (opts.tools) return reject(err('tools_unavailable', 'the mock does not support page functions (tools)'))
      if (opts.images) return reject(err('images_unavailable', 'the mock cannot send images'))
      const args = plain({ input: typeof input === 'string' ? input : input, modelTier: opts.modelTier || 'default', verb })
      const key = JSON.stringify(args)
      const gc = opts.cache === false ? 0 : (opts.cache?.gcTime || 300000)
      let text = ''
      const finish = r => {
        if (verb === 'json') { try { resolve(parseJson(r.text)) } catch (e) { reject(e) } } else resolve(r)
      }
      // Anything aborted before sending sends nothing (abort within the same synchronous task)
      queueMicrotask(async () => {
        if (opts.signal?.aborted) return reject(err('cancelled', 'cancelled'))
        const hit = sampleCache.get(key)
        if (gc && hit && Date.now() - hit.at < gc && !opts.cache?.refresh) {
          setTimeout(() => { opts.onText?.({ text: hit.result.text, delta: hit.result.text }); finish(hit.result) }, 0)
          return
        }
        const id = 'sm-' + newId()
        let done = false
        const end = () => { done = true; sampleCalls.delete(id) }
        sampleCalls.set(id, {
          onEvent: m => {
            if (done) return
            if (m.delta) { text += m.delta; try { opts.onText?.({ text, delta: m.delta }) } catch (e) { console.error(e) } }
            if (m.result) { end(); if (gc) sampleCache.set(key, { at: Date.now(), result: m.result }); finish(m.result) }
            if (m.error) { end(); reject(err(m.error.code, m.error.message, m.error.code === 'refused' || !text ? {} : { text })) }
          }
        })
        opts.signal?.addEventListener('abort', () => {
          if (done) return
          end()
          rpc('sample.cancel', { id }).catch(() => {})
          reject(err('cancelled', 'cancelled', text ? { text } : {}))
        })
        await openEvents()
        rpc('sample.start', { id, ...args }).catch(e => { if (!done) { end(); reject(e) } })
      })
    })
  }
  const sample = Object.freeze(Object.assign((input, opts) => call('text', input, opts), {
    json: (input, opts) => call('json', input, opts),
    limits: async () => ({ maxPromptBytes: 262144, modelTiers: ['default', 'complex', 'quick'] })
  }))

  // ---- user ----
  const V = CFG.viewer || {}
  const me = () => ({ id: V.id ?? null, name: V.name || '', avatarUrl: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E', color: '#7c6cf0', email: V.email ?? null, isOwner: !!V.isOwner, canEdit: !!V.canEdit })
  const user = Object.freeze({
    isOwner: async () => !!V.isOwner,
    canEdit: async () => !!V.canEdit,
    can: async name => (V.can === null ? null : !!(V.can || {})[name]),
    me: async () => me(),
    id: async () => V.id ?? null,
    name: async () => V.name || '',
    avatarUrl: async () => (V.id ? me().avatarUrl : null),
    email: async () => V.email ?? null,
    profiles: async ids => Object.fromEntries([].concat(ids).map(id => [id, { id, name: (V.people || {})[id] || (id === V.id ? V.name || '' : ''), avatarUrl: me().avatarUrl, color: '#7c6cf0', email: null, isMe: id === V.id, guest: false, roles: null }])),
    search: async () => []
  })

  // ---- use ----
  const spaces = { db, comments, sample, user }
  const memo = new Map()
  const use = name => {
    if (!memo.has(name)) {
      memo.set(name, (async () => {
        const caps = await rpc('use', { name })   // Read server config (varies per scenario)
        await sleep(caps.delay ?? 50)
        if (!caps.available || !spaces[name]) return null
        return spaces[name]
      })().catch(() => null))
    }
    return memo.get(name)
  }
  window.claude = Object.freeze({ use })

  // ---- Shell operations (called by whatever drives the browser, not by page code) ----
  // Behavior when clicking an element in comment mode, writing a comment, and pressing "Send to Claude":
  // Cannot comment inside data-uncommentable. If a data-comment-target element exists, anchor to it.
  // Before sending, ask handlers registered via onSendToClaude in order; if handled, post a normal comment without sending to Claude.
  window.__artifactMock = Object.freeze({
    async shellComment (selector, text, { toClaude = true, label } = {}) {
      const el = document.querySelector(selector)
      if (!el) return { posted: false, reason: 'not_found' }
      if (el.closest('[data-uncommentable]')) return { posted: false, reason: 'uncommentable' }
      const target = el.closest('[data-comment-target]') || el
      const anchor = anchorOf(target)
      if (toClaude) {
        for (const l of sendListeners.slice()) {
          const ctl = new AbortController()
          let ans
          try { ans = await l({ text, anchor: anchor.path, label }, { signal: ctl.signal }) } catch (e) { console.error(e); continue }
          if (ans?.handled) {
            const r = await rpc('comments.shell', { anchor, text, label, toClaude: false, pageReply: ans.reply || '' })
            return { posted: true, handledByPage: true, reply: ans.reply || '', ...r }
          }
        }
      }
      const r = await rpc('comments.shell', { anchor, text, label, toClaude })
      return { posted: true, handledByPage: false, ...r }
    }
  })
})()
