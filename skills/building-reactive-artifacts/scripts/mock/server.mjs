// Mock server for the artifact runtime. Injects shim.js into any HTML page and serves it,
// exposing db, comments, sample (queries to Claude), and user to the page in the same shape as the real runtime.
// Anything the page sends to Claude (sendToClaude, shell comments, sample, pasted instructions) is passed to the agent handler.
// The agent handler returns results through actions named like MCP tools (db_write, reply_comment, resolve_comment) and sample answers (answer).
//
// Run: node server.mjs <page.html | page.mjs> [--port 8765] [--handler '<command>'] [--seed seed.json] [--config config.json] [--no-artifact]
//   page.mjs exports a default async ({ docs, mock }) => html, called on each load.
// Control over HTTP, for whatever drives the browser (see the routes below the page route):
//   GET  /__mock/state                     config, documents, threads, requests, log, busy, paused
//   POST /__mock/reset  { config, seed }   restore the initial state; config merges over the defaults
//   POST /__mock/resume                    continue from a state listed in config.pauseAt
//   POST /__mock/paste  <text>             pass a pasted request to the handler
// In the page, window.__artifactMock.shellComment(selector, text, { toClaude }) acts as the host's comment mode.
// From code: const mock = await startMock({ page, handler, config }); mock.reset({ config, seed }) as above.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASE = '/__mock'
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const iso = () => new Date().toISOString()
const LEVELS = ['view', 'interact', 'admin', 'owner']
const isObj = v => v && typeof v === 'object' && !Array.isArray(v)

// Default configuration. Time values are in milliseconds.
export function defaultConfig () {
  return {
    artifact: true,             // false: do not inject the shim (when opened as a plain HTML file; no window.claude)
    caps: { db: true, comments: true, sample: true, user: true },   // disabled features resolve to null in use()
    useDelay: { db: 50, comments: 50, sample: 50, user: 20 },        // delay until use() resolves (same when it resolves to null)
    viewer: { id: 'u_viewer', name: 'Viewer', level: 'owner', isOwner: true, canEdit: true, can: { 'data.write': true } },   // the owner; set another level to try other viewers
    rules: [],                  // DB rules: { path, read, write }. read and write are view, interact, admin, owner
    wake: 'available',          // answer for canSendToClaude: available, writers_only, no_session, off
    onSendToClaude: false,      // true: expose onSendToClaude on comments (the host offers it with composer_only, not the full form)
    cachedFirst: false,         // true: emit an initial empty snapshot with fromCache: true on collection subscriptions
    agent: { pickup: 1500 },    // time from sending to Claude until the agent starts reading
    sample: { firstText: 1200, chunkMs: 80, chunkChars: 12 },        // sample thinking time, text chunk interval, and chunk size
    limits: { threads: 200, replies: 100 },
    pauseAt: [],                // states (page.call, agent.working, ...) at which the mock waits for POST /__mock/resume
    faults: []                  // fault injection: { at, code, times, message, when, after } (see takeFault below)
  }
}
function merge (base, over) {
  if (!isObj(over)) return over === undefined ? base : over
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v
  return out
}

// ---- DB ----
// A new document starts at version 1 and increments by 1 on each write.
// Page writes (set, update, delete) are last-write-wins and ignore the version. Agent writes (db_write) require ifVersion for existing documents,
// and reject the whole call if even one mismatches (version_mismatch).
export class MockDb {
  constructor (onChange) { this.docs = new Map(); this.onChange = onChange }
  get (path) { const d = this.docs.get(path); return d ? { path, data: structuredClone(d.data), version: d.version, updatedAt: d.updatedAt } : null }
  list (col) {
    return [...this.docs.entries()].filter(([p]) => p.split('/').slice(0, -1).join('/') === col)
      .map(([p, d]) => ({ id: p.split('/').pop(), path: p, data: structuredClone(d.data), version: d.version, updatedAt: d.updatedAt }))
  }
  dump () { return [...this.docs.entries()].map(([path, d]) => ({ path, data: d.data, version: d.version })) }
  clear () { const gone = [...this.docs.keys()]; this.docs.clear(); if (gone.length) this.onChange(gone.map(path => ({ path, data: null }))) }
  // Agent writes. op is set, merge, update, or delete. A value of { "__delete__": true } deletes that field.
  write (ops) {
    for (const op of ops) {
      if (op.path.split('/').length % 2) throw { code: 'invalid_argument', message: 'not a document path: ' + op.path, path: op.path }
      const have = this.docs.get(op.path)
      if (op.ifVersion === 'latest') op.ifVersion = have?.version
      if (have && op.ifVersion !== have.version) throw { code: 'version_mismatch', message: `version mismatch: ${op.path} (requested ${op.ifVersion ?? 'none'}, current ${have.version})`, path: op.path, version: have.version }
      if (!have && op.ifVersion != null && op.op !== 'delete') throw { code: 'version_mismatch', message: 'document is missing: ' + op.path, path: op.path }
      if (!have && op.op === 'update') throw { code: 'invalid_argument', message: 'no document to update: ' + op.path, path: op.path }
    }
    return this.apply(ops)
  }
  apply (ops) {
    const changed = []
    for (const op of ops) {
      const have = this.docs.get(op.path)
      if (op.op === 'delete') {
        if (have) { this.docs.delete(op.path); changed.push({ path: op.path, data: null }) }
        continue
      }
      const data = op.op === 'set' ? structuredClone(op.data) : mergeFields(structuredClone(have?.data || {}), structuredClone(op.data))
      const doc = { data, version: (have?.version || 0) + 1, updatedAt: iso() }
      this.docs.set(op.path, doc)
      changed.push({ path: op.path, data, version: doc.version })
    }
    if (changed.length) this.onChange(changed)
    return changed.map(c => ({ path: c.path, version: c.version ?? null }))
  }
  // Simulate a write by another writer (same content, version advances)
  bump (path) { const d = this.docs.get(path); if (d) this.apply([{ op: 'set', path, data: d.data }]) }
}
function mergeFields (a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (isObj(v) && v.__delete__ === true) delete a[k]
    else if (isObj(v) && isObj(a[k])) a[k] = mergeFields(a[k], v)
    else a[k] = v
  }
  return a
}

// DB rules: determine read/write levels from matching rules in order of depth (deepest wins). Root defaults are read: view, write: interact.
// data/users/<id> is invisible to everyone except that viewer (when no rule exists for data/users).
function access (rules, viewer, path) {
  const segs = path.split('/')
  let read = 'view'; let write = 'interact'
  const sorted = rules.map(r => ({ ...r, segs: r.path ? r.path.split('/') : [] })).sort((a, b) => a.segs.length - b.segs.length)
  let other = false
  for (const r of sorted) {
    const hit = r.segs.every((s, i) => (s === '{self}' ? segs[i] === viewer.id : s === segs[i])) && r.segs.length <= segs.length
    const selfOther = r.segs.at(-1) === '{self}' && r.segs.slice(0, -1).every((s, i) => s === segs[i]) && segs.length >= r.segs.length && segs[r.segs.length - 1] !== viewer.id
    if (selfOther) other = true
    if (!hit) continue
    if (r.read) read = r.read
    if (r.write) write = r.write
  }
  if (segs[0] === 'data' && segs[1] === 'users' && segs.length > 2 && segs[2] !== viewer.id && !rules.some(r => r.path === 'data/users')) other = true
  const lv = LEVELS.indexOf(viewer.level || 'interact')
  const ok = need => need !== 'self' && lv >= LEVELS.indexOf(need)
  return { read: !other && ok(read), write: !other && ok(write) }
}

// ---- Startup ----
// opts.page: path to an HTML file, a function returning HTML (async ({ docs, mock }) => html), or { command, output, cwd } (built by a command on each open)
// opts.handler: agent handler (scripted or command from handlers.mjs, or an object of the same shape)
export async function startMock (opts = {}) {
  let config = merge(defaultConfig(), opts.config || {})
  const log = []
  const logFile = opts.logFile
  if (logFile) mkdirSync(dirname(logFile), { recursive: true })
  const say = (kind, text = '') => {
    const e = { at: iso(), kind, text }
    log.push(e)
    if (log.length > 5000) log.splice(0, 1000)
    if (opts.verbose) console.log(`[${e.at.slice(11, 19)}] ${kind} ${text}`)
    if (logFile) appendFileSync(logFile, JSON.stringify(e) + '\n')
  }
  const clients = new Set()
  const send = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)
  const visible = path => access(config.rules, config.viewer, path).read
  const db = new MockDb(changed => {
    const seen = changed.filter(c => visible(c.path))
    if (seen.length) for (const c of clients) send(c, 'change', seen)
    mock.emit('db', changed)
  })
  let threads = new Map()
  let requests = []
  let faults = []
  let seq = 0
  const samples = new Map()
  const timers = new Set()
  let handler = opts.handler || null
  let agentChain = Promise.resolve()
  let agentQueued = 0
  let agentBusy = 0
  const listeners = new Map()
  let paused = null

  // ---- Fault injection ----
  function setFaults (list) { faults = (list || []).map(f => ({ times: 1, ...f, fired: 0 })) }
  setFaults(config.faults)
  function takeFault (at, args = {}) {
    for (const f of faults) {
      if (f.at !== at || f.fired >= f.times) continue
      if (f.when === 'thread' && !args.threadId) continue
      if (f.when === 'anchor' && !args.anchor) continue
      if (typeof f.when === 'function' && !f.when(args)) continue
      f.fired++
      say('fault', `${at} ${f.code}`)
      mock.emit('fault', { at, code: f.code })
      return f
    }
    return null
  }
  const reject = f => { throw { code: f.code, message: f.message || `injected fault (${f.code})` } }

  // ---- Intermediate state notifications ----
  // hook(name, info): report a state; wait there when onPhase is set or the state is listed in config.pauseAt
  const mock = {
    on (ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev).delete(fn) },
    emit (ev, data) { for (const fn of listeners.get(ev) || []) { try { fn(data) } catch (e) { console.error(e) } } },
    onPhase: null
  }
  async function hook (phase, info = {}) {
    say('phase', phase + (info.id ? ' ' + info.id : ''))
    mock.emit('phase', { phase, ...info })
    if (mock.onPhase) { try { await mock.onPhase(phase, info) } catch (e) { say('error', 'onPhase: ' + (e?.message || e)) } }
    // A state matches an entry of pauseAt by its name, or by "name@text" where the call or request contains text.
    const hit = (config.pauseAt || []).some(p => { const [n, t] = p.split('@'); return n === phase && (!t || JSON.stringify(info).includes(t)) })
    if (hit) {
      say('paused', phase)
      await new Promise(resolve => { paused = { phase, info, resolve } })
      say('resumed', phase)
    }
  }
  const later = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t) }

  // ---- Agent handling ----
  // Request: { id, kind: comment | sample | paste, text, anchor, label, threadId, input, verb, modelTier }
  // Pass the handler only what a real agent receives (text, anchor, thread); never the page DOM.
  const view = () => ({
    get: path => db.get(path),
    list: col => db.list(col),
    dump: () => db.dump().map(d => ({ path: d.path, data: structuredClone(d.data), version: d.version }))
  })
  function ctxFor (req) {
    return {
      request: req,
      db: view(),
      config,
      say,
      sleep,
      phase: (name, info) => hook(name, { id: req.id, ...info }),
      apply: actions => applyActions(req, actions),
      mock
    }
  }
  async function applyActions (req, actions) {
    for (const a of [].concat(actions || [])) {
      if (a.wait) { await sleep(a.wait); continue }
      if (a.phase) { await hook(a.phase, { id: req.id }); continue }
      if (a.db_write) {
        const ops = a.db_write.ops.map(o => ({ ...o }))
        const f = takeFault('agent.db_write', { ops })
        if (f) {
          if (f.code === 'version_mismatch') { const p = ops.find(o => db.get(o.path))?.path; if (p) db.bump(p) } else reject(f)
        }
        try {
          const r = db.write(ops)
          say('db_write', ops.map(o => `${o.op} ${o.path}`).join(', '))
          req.writes = (req.writes || []).concat(r)
          await hook('agent.db_write', { id: req.id, paths: ops.map(o => o.path) })
        } catch (e) {
          say('conflict', e.message)
          await hook('agent.conflict', { id: req.id, error: e })
          throw e
        }
        continue
      }
      if (a.reply_comment) {
        const t = threads.get(a.reply_comment.thread || req.threadId)
        if (!t) throw { code: 'not_found', message: 'no such thread: ' + (a.reply_comment.thread || req.threadId) }
        t.comments.push({ id: 'c-' + (++seq), author: 'claude', text: a.reply_comment.text, at: iso() })
        say('reply_comment', `${t.id} ${a.reply_comment.text.slice(0, 60).replace(/\n/g, ' ')}`)
        mock.emit('thread', t)
        continue
      }
      if (a.resolve_comment) {
        const t = threads.get(a.resolve_comment.thread || req.threadId)
        if (t) { t.resolved = true; say('resolve_comment', t.id) }
        continue
      }
      if (a.answer || a.error) { req.result = a; continue }
      throw { code: 'invalid', message: 'unknown action: ' + JSON.stringify(a).slice(0, 80) }
    }
  }
  function enqueueAgent (req) {
    requests.push(req)
    agentQueued++
    req.phase = 'received'
    later(0, () => {
      agentChain = agentChain.then(async () => {
        agentQueued--; agentBusy++
        try {
          await hook('agent.waiting', { id: req.id, kind: req.kind })
          await sleep(config.agent.pickup)
          req.phase = 'working'
          await hook('agent.working', { id: req.id, kind: req.kind })
          if (takeFault('agent', req)) { req.faulted = true; throw { code: 'agent_failed', message: 'the agent could not finish (injected fault)' } }
          if (!handler) throw { code: 'no_handler', message: 'no agent handler (handler) configured' }
          await handler.handle(req, ctxFor(req))
          req.phase = 'done'
          await hook('agent.done', { id: req.id, kind: req.kind })
        } catch (e) {
          req.phase = 'failed'; req.error = { code: e?.code || 'error', message: e?.message || String(e) }
          say('error', `agent ${req.id}: ${req.error.message}`)
          await hook('agent.failed', { id: req.id, error: req.error })
        } finally { agentBusy-- }
      })
    })
  }

  // ---- sample ----
  // Pass the request to the handler, receive an answer or error, and stream it in chunks at the configured interval.
  function startSample (res, args) {
    const req = { id: args.id, kind: 'sample', input: args.input, verb: args.verb, modelTier: args.modelTier, text: typeof args.input === 'string' ? args.input : args.input.at(-1).content }
    requests.push(req)
    const st = { req, cancelled: false, done: false }
    samples.set(args.id, st)
    const out = m => { for (const c of clients) send(c, 'sample', { id: args.id, ...m }) }
    ;(async () => {
      try {
        await hook('sample.thinking', { id: req.id })
        const f = takeFault('sample', req)
        await sleep(config.sample.firstText)
        if (st.cancelled) return
        let result
        if (f && !f.after) result = { error: { code: f.code, message: f.message || `injected fault (${f.code})` } }
        else {
          if (!handler) throw { code: 'upstream_error', message: 'no agent handler (handler) configured' }
          await handler.handle(req, ctxFor(req))
          result = req.result || { error: { code: 'empty_completion', message: 'no answer' } }
        }
        if (result.answer) {
          const text = String(result.answer.text || '')
          const cut = f?.after ? Math.min(f.after, text.length) : text.length
          let first = true
          for (let i = 0; i < cut; i += config.sample.chunkChars) {
            if (st.cancelled) return
            out({ delta: text.slice(i, Math.min(i + config.sample.chunkChars, cut)) })
            if (first) { first = false; await hook('sample.streaming', { id: req.id }) }
            await sleep(config.sample.chunkMs)
          }
          if (f?.after) result = { error: { code: f.code, message: f.message || `injected fault (${f.code})` } }
          else result = { result: { text, truncated: !!result.answer.truncated, modelTierApplied: req.modelTier === 'inherit' ? 'default' : req.modelTier } }
        }
        if (st.cancelled) return
        out(result)
        req.phase = result.error ? 'failed' : 'done'
        if (result.error) { req.error = result.error; req.faulted = !!f }
        await hook(result.error ? 'sample.failed' : 'sample.done', { id: req.id, error: result.error })
      } catch (e) {
        out({ error: { code: e?.code || 'upstream_error', message: e?.message || String(e) } })
      } finally { st.done = true }
    })()
    return null
  }

  // ---- Comments ----
  function newThread (anchor, label) {
    if (threads.size >= config.limits.threads) throw { code: 'thread_limit', message: 'thread limit reached' }
    const t = { id: 'th-' + (++seq), anchor, label: label || '', resolved: false, comments: [] }
    threads.set(t.id, t)
    return t
  }
  function addComment (t, text, extra = {}) {
    if (t.comments.length >= config.limits.replies) throw { code: 'reply_limit', message: 'comment limit reached for this thread' }
    const c = { id: 'c-' + (++seq), author: 'viewer', text, at: iso(), ...extra }
    t.comments.push(c)
    mock.emit('thread', t)
    return c
  }
  function toClaude (t, c, text, from) {
    const req = { id: 'rq-' + (++seq), kind: 'comment', from, text, threadId: t.id, anchor: t.anchor?.path ?? null, label: t.label, fresh: t.comments.length === 1 }
    say('to_claude', `${from} ${t.id} ${text.slice(0, 60).replace(/\n/g, ' ')}`)
    // As on the host, only the owner's own comments wake the session; anyone else's stay in the thread.
    if (!config.viewer.isOwner) { say('to_claude', `not delivered: ${config.viewer.id} is not the owner`); return req }
    enqueueAgent(req)
    return req
  }
  const capOk = name => config.caps[name] !== false

  // ---- Calls from the page ----
  const rpc = {
    use: ({ name }) => ({ available: config.artifact !== false && config.caps[name] !== false && name in config.caps, delay: config.useDelay[name] ?? 50 }),
    'db.listen': ({ path }) => { const f = takeFault('db.listen', { path }); if (f) reject(f); return null },
    'db.get': ({ path }) => { const f = takeFault('db.get', { path }); if (f) reject(f); return null },
    'db.set': args => pageWrite('set', args),
    'db.update': args => pageWrite('update', args),
    'db.delete': args => pageWrite('delete', args),
    'db.acquire': ({ path, holder, ttlMs, data }) => {
      const f = takeFault('db.acquire', { path }); if (f) reject(f)
      const d = db.get(path)
      const lease = d?.data?.__lease
      const now = Date.now()
      if (lease && lease.holder !== holder && Date.parse(lease.expiresAt) > now) return { acquired: false, expiresAt: lease.expiresAt }
      const expiresAt = new Date(now + Math.min(Math.max(ttlMs || 30000, 1000), 600000)).toISOString()
      const r = db.apply([{ op: 'merge', path, data: { ...(data || {}), __lease: { holder, expiresAt } } }])
      return { acquired: true, version: r[0].version, expiresAt, holder }
    },
    'comments.canSendToClaude': () => config.wake,
    'comments.openComposer': ({ anchor, quote }) => { say('composer', anchor.path + (quote ? ' "' + quote.slice(0, 40) + '"' : '')); mock.emit('composer', { anchor, quote }); return { opened: true } },
    'comments.create': ({ anchor, text }) => {
      const f = takeFault('comments.create', { anchor }); if (f) reject(f)
      const t = newThread(anchor); const c = addComment(t, text, { from: 'page' })
      say('comment', `${t.id} ${text.slice(0, 60)}`)
      return { threadId: t.id, commentId: c.id }
    },
    'comments.reply': ({ threadId, text }) => {
      const f = takeFault('comments.reply', { threadId }); if (f) reject(f)
      const t = threads.get(threadId); if (!t) throw { code: 'not_found', message: 'no such thread' }
      return { commentId: addComment(t, text, { from: 'page' }).id }
    },
    'comments.sendToClaude': args => {
      if (config.wake !== 'available') throw { code: 'claude_unavailable', message: `cannot send to Claude (${config.wake})` }
      const f = takeFault('comments.sendToClaude', args); if (f) reject(f)
      let t
      if (args.threadId) { t = threads.get(args.threadId); if (!t) throw { code: 'not_found', message: 'no such thread' } } else t = newThread(args.anchor)
      const c = addComment(t, args.text, { from: 'page', toClaude: true })
      toClaude(t, c, args.text, 'page')
      return { threadId: t.id, commentId: c.id }
    },
    'comments.resolve': ({ threadId, resolved }) => { const t = threads.get(threadId); if (!t) throw { code: 'not_found', message: 'no such thread' }; t.resolved = !!resolved; return null },
    'comments.delete': ({ threadId }) => { threads.delete(threadId); return null },
    // Writes from shell comment mode (usable regardless of page declarations)
    'comments.shell': ({ anchor, text, label, toClaude: send, pageReply }) => {
      if (send && config.wake !== 'available') throw { code: 'claude_unavailable', message: `cannot send to Claude (${config.wake})` }
      const t = newThread(anchor, label)
      const c = addComment(t, text, { from: 'shell', toClaude: !!send })
      if (pageReply) t.pageReply = pageReply
      const req = send ? toClaude(t, c, text, 'shell') : null
      if (!send) say('comment', `shell ${t.id} ${text.slice(0, 60)}${pageReply ? ' (handled by page: ' + pageReply + ')' : ''}`)
      return { threadId: t.id, commentId: c.id, request: req?.id || null }
    },
    'sample.start': (args, res) => startSample(res, args),
    'sample.cancel': ({ id }) => { const s = samples.get(id); if (s && !s.done) { s.cancelled = true; s.done = true; s.req.phase = 'cancelled'; say('sample', 'cancelled ' + id) } return null }
  }
  function pageWrite (op, { path, data }) {
    const f = takeFault('db.' + op, { path, data }); if (f) reject(f)
    if (!access(config.rules, config.viewer, path).write) throw { code: 'invalid_argument', message: 'this viewer cannot write here: ' + path }
    if (op !== 'delete' && JSON.stringify(data).length > 256 * 1024) throw { code: 'invalid_argument', message: 'document exceeds 256 KiB' }
    if (op === 'update' && !db.get(path)) throw { code: 'invalid_argument', message: 'no document to update: ' + path }
    db.apply([{ op: op === 'update' ? 'merge' : op, path, data }])
    say('page ' + op, path)
    return null
  }

  // ---- Serve the page ----
  const shimSrc = () => readFileSync(join(HERE, 'shim.js'), 'utf8')
  async function pageHtml () {
    const p = opts.page
    let html
    if (typeof p === 'function') html = await p({ docs: db.dump(), mock })
    else if (typeof p === 'string') html = readFileSync(p, 'utf8')
    else if (p?.command) { await run(p.command, p.cwd); html = readFileSync(p.output, 'utf8') } else throw new Error('no page configured')
    return config.artifact === false ? html : inject(html)
  }
  function inject (html) {
    const cfg = { base: BASE, cachedFirst: config.cachedFirst, onSendToClaude: config.onSendToClaude, viewer: config.viewer }
    const tag = `<script>window.__ARTIFACT_MOCK_CONFIG__=${JSON.stringify(cfg).replace(/</g, '\\u003c')};\n${shimSrc()}</script>\n`
    // Insert right after <head> if present, otherwise right after <html>; if neither, put it at the start of the page (body-only fragment).
    const m = html.match(/<head(\s[^>]*)?>/i) || html.match(/<html(\s[^>]*)?>/i)
    if (m) return html.slice(0, m.index + m[0].length) + '\n' + tag + html.slice(m.index + m[0].length)
    const dt = html.match(/^\s*<!doctype[^>]*>/i)
    return dt ? dt[0] + '\n' + tag + html.slice(dt[0].length) : tag + html
  }
  const run = (command, cwd) => new Promise((resolve, reject) => {
    const p = spawn(command, { shell: true, cwd: cwd || process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    p.stderr.on('data', b => { err += b })
    p.on('close', code => (code ? reject(new Error(`${command}: ${err.trim()}`)) : resolve()))
  })
  const staticDir = opts.static || (typeof opts.page === 'string' ? dirname(resolve(opts.page)) : null)
  const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' }

  const body = req => new Promise(resolve => { let s = ''; req.on('data', b => { s += b }); req.on('end', () => resolve(s)) })
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x')
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        return res.end(await pageHtml())
      }
      if (url.pathname === BASE + '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return send(res, 'dump', db.dump().filter(d => visible(d.path)))
      }
      if (url.pathname === BASE + '/rpc' && req.method === 'POST') {
        const { fn, args } = JSON.parse(await body(req))
        res.writeHead(200, { 'content-type': 'application/json' })
        try {
          if (!rpc[fn]) throw { code: 'capability_removed', message: 'call not provided by the mock: ' + fn }
          const cap = fn.split('.')[0]
          if (cap in config.caps && fn !== 'comments.shell' && !capOk(cap)) throw { code: 'not_granted', message: 'not available in this view' }
          if (fn !== 'use') await hook('page.call', { fn, args })
          return res.end(JSON.stringify({ value: (await rpc[fn](args || {}, res)) ?? null }))
        } catch (e) { return res.end(JSON.stringify({ error: { code: e?.code || 'upstream_error', message: e?.message || String(e) } })) }
      }
      if (url.pathname === BASE + '/state') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify(state(), null, 1))
      }
      if (url.pathname === BASE + '/reset' && req.method === 'POST') {
        const b = await body(req)
        if (paused) { paused.resolve(); paused = null }
        await mock.reset(b ? JSON.parse(b) : {})
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end('{"ok":true}')
      }
      if (url.pathname === BASE + '/resume' && req.method === 'POST') {
        const was = paused?.phase || null
        if (paused) { paused.resolve(); paused = null }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ resumed: was }))
      }
      if (url.pathname === BASE + '/paste' && req.method === 'POST') {
        const r = mock.paste(await body(req))
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ request: r.id }))
      }
      if (staticDir) {
        const f = resolve(staticDir, '.' + decodeURIComponent(url.pathname))
        if (f.startsWith(staticDir) && existsSync(f) && statSync(f).isFile()) {
          res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' })
          return res.end(readFileSync(f))
        }
      }
      res.writeHead(404); res.end()
    } catch (e) { res.writeHead(500); res.end(String(e?.stack || e)) }
  })
  await new Promise(resolve => server.listen(opts.port ?? 0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  say('listen', url)

  function state () {
    return {
      config: { ...config, faults: undefined },
      faults: faults.map(f => ({ at: f.at, code: f.code, times: f.times, fired: f.fired })),
      docs: db.dump(),
      threads: [...threads.values()],
      requests: requests.map(r => ({ id: r.id, kind: r.kind, from: r.from, text: r.text?.slice(0, 200), threadId: r.threadId, anchor: r.anchor, phase: r.phase, error: r.error, faulted: !!r.faulted })),
      log: log.slice(-100),
      busy: busy(),
      paused: paused ? { phase: paused.phase, info: paused.info } : null
    }
  }
  const busy = () => agentQueued > 0 || agentBusy > 0 || timers.size > 0 || [...samples.values()].some(s => !s.done) || !!handler?.busy?.()

  Object.assign(mock, {
    url,
    db,
    log,
    say,
    state,
    busy,
    // Pass a pasted instruction to the agent (flow when opened as an HTML file)
    paste (text) {
      const req = { id: 'rq-' + (++seq), kind: 'paste', text }
      say('paste', text.slice(0, 80).replace(/\n/g, ' '))
      enqueueAgent(req)
      return req
    },
    // Have the handler read the request with nothing else and return its actions without applying them (checks whether the instruction stands on its own).
    async plan (req) {
      if (!handler?.plan) throw new Error('this handler has no plan')
      return handler.plan(req, { db: null })
    },
    fault (spec) { const f = { times: 1, ...spec, fired: 0 }; faults.push(f); return f },
    setHandler (h) { handler = h },
    // Reset to the initial state for a scenario. seed: [{ path, data }]
    async reset ({ config: over, seed, handler: h } = {}) {
      for (const s of samples.values()) s.cancelled = true
      samples.clear()
      config = merge(merge(defaultConfig(), opts.config || {}), over || {})
      setFaults(config.faults)
      threads = new Map(); requests = []
      db.clear()
      if (seed?.length) db.apply(seed.map(s => ({ op: 'set', path: s.path, data: s.data })))
      if (h !== undefined) handler = h
      for (const c of clients) send(c, 'dump', db.dump().filter(d => visible(d.path)))
    },
    async idle (ms = 60000) {
      const end = Date.now() + ms
      while (Date.now() < end) { if (!busy()) return true; await sleep(150) }
      return false
    },
    reloadPages () { for (const c of clients) send(c, 'reload', {}) },
    async stop () {
      for (const t of timers) clearTimeout(t)
      for (const c of clients) c.end()
      server.close()
      await handler?.stop?.()
      say('stop')
    }
  })
  // Values that change per scenario return the current value on each read.
  Object.defineProperties(mock, {
    config: { get: () => config, enumerable: true },
    threads: { get: () => [...threads.values()], enumerable: true },
    requests: { get: () => requests, enumerable: true },
    faults: { get: () => faults, enumerable: true },
    handler: { get: () => handler, enumerable: true }
  })
  if (handler?.start) await handler.start(ctxFor({ id: 'start', kind: 'start' }))
  return mock
}

// ---- Run standalone ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const opt = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const page = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
  if (!page) { console.error('usage: node server.mjs <page.html | page.mjs> [--port 8765] [--handler <command>] [--seed seed.json] [--config config.json] [--no-artifact]'); process.exit(2) }
  const { command } = await import(pathToFileURL(join(HERE, 'handlers.mjs')).href)
  const pageArg = page.endsWith('.mjs') ? (await import(pathToFileURL(resolve(page)).href)).default : resolve(page)
  const config = opt('--config') ? JSON.parse(readFileSync(opt('--config'), 'utf8')) : {}
  if (argv.includes('--no-artifact')) config.artifact = false
  const mock = await startMock({
    page: pageArg,
    static: dirname(resolve(page)),
    port: +(opt('--port') || 8765),
    verbose: argv.includes('--verbose'),
    handler: opt('--handler') ? command(opt('--handler')) : null,
    config
  })
  if (opt('--seed')) await mock.reset({ seed: JSON.parse(readFileSync(opt('--seed'), 'utf8')) })
  console.log(`Mock server: ${mock.url} (state at ${mock.url}__mock/state). Press Ctrl+C to stop.`)
  const quit = async () => { await mock.stop(); process.exit(0) }
  process.on('SIGINT', quit)
  process.on('SIGTERM', quit)
}
