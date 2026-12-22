#!/usr/bin/env node
// The stand-in session for the sample page (page.html), run by the mock's command handler.
// It reads { request, db } on stdin (db is null when the agent may not read the database) and prints { actions }.
// It calls no model; it edits by fixed rules, so that scenarios are repeatable:
// - a wake comment naming requests/<viewer>: record the receipt in status/<viewer>, work, then write the result
//   (an edit changes doc/main; a question gets an answer in status/<viewer>), and reply in the thread
// - a comment on a paragraph: apply 'Replace "X" with "Y"' to that paragraph and reply
// - pasted requests: read only the JSON block of the batch, carry out each request, and write the document with
//   what was handled (and, when the page has a database, each request's status)
// An edit that asks for anything but a replacement or a tone, and a question with no word of four letters or more, fail
// with that reason.
import { readFileSync } from 'node:fs'

const { request: req, db } = JSON.parse(readFileSync(0, 'utf8'))
const out = actions => { process.stdout.write(JSON.stringify({ actions })); process.exit(0) }
// paragraphs are stored keyed by id and handled here as a list in order
const listed = doc => ({ ...doc, paragraphs: Object.entries(doc.paragraphs).map(([id, p]) => ({ id, ...p })).sort((a, b) => a.order - b.order) })
const keyed = list => Object.fromEntries(list.map(({ id, ...p }) => [id, p]))
const docOf = path => db?.find(d => d.path === path) || null
// the shared content starts as the document in the page's own data, until the session first writes it
const pageDoc = () => JSON.parse(readFileSync(new URL('page.html', import.meta.url), 'utf8').match(/<script type="application\/json" id="page-data">([\s\S]*?)<\/script>/)[1]).doc
const mainDoc = () => { const d = docOf('doc/main'); return { data: listed(d?.data || pageDoc()), version: d?.version ?? null } }
// the write of the shared content: only the paragraphs that differ and the given fields, or all of it the first time
function writeDoc (d, next, fields, version = d.version) {
  if (!version) return { op: 'set', path: 'doc/main', data: { ...next, paragraphs: keyed(next.paragraphs), ...fields } }
  const ids = changedIds(d.data, next)
  return { op: 'merge', path: 'doc/main', ifVersion: version, data: { ...(ids.length ? { paragraphs: keyed(next.paragraphs.filter(p => ids.includes(p.id))) } : {}), ...fields } }
}
const now = () => new Date().toISOString()
// status/<viewer> keeps the latest few requests only, so that the document stays small
const KEEP = 5

const CONTRACTIONS = [['do not', "don't"], ['did not', "didn't"], ['is not', "isn't"], ['it is', "it's"], ['we will', "we'll"], ['we are', "we're"], ['there is', "there's"], ['cannot', "can't"], ['will not', "won't"]]
function retone (s, tone) {
  for (const [long, short] of CONTRACTIONS) {
    const [from, to] = tone === 'formal' ? [short, long] : [long, short]
    s = s.replace(new RegExp(`\\b${from}\\b`, 'gi'), m => (m[0] === m[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to))
  }
  return s
}
// n counts the paragraphs that changed, which is what the reader sees highlighted
function revise (doc, tone, instruction) {
  let n = 0
  const pairs = [...(instruction || '').matchAll(/replace\s+"([^"]+)"\s+with\s+"([^"]+)"/gi)].map(m => [m[1], m[2]])
  const paragraphs = doc.paragraphs.map(p => {
    let t = p.text
    for (const [a, b] of pairs) t = t.split(a).join(b)
    if (tone && tone !== 'keep') t = retone(t, tone)
    if (t !== p.text) n++
    return { ...p, text: t }
  })
  return { doc: { ...doc, paragraphs }, n }
}
const ONLY = 'the stand-in session only applies Replace "X" with "Y" and tone changes'
const hasPairs = text => /replace\s+"[^"]+"\s+with\s+"[^"]+"/i.test(text || '')
const changedIds = (a, b) => b.paragraphs.filter((p, i) => p.text !== a.paragraphs[i]?.text).map(p => p.id)
function answer (doc, question) {
  const words = question.toLowerCase().match(/[a-z]{4,}/g) || []
  const hit = doc.paragraphs.find(p => words.some(w => p.text.toLowerCase().includes(w.replace(/s$/, ''))))
  return hit
    ? `From paragraph ${doc.paragraphs.indexOf(hit) + 1}: ${hit.text}`
    : `The report does not say. It has ${doc.paragraphs.length} paragraphs, about this week's import, the differences found and next week's plan.`
}

if (req.kind === 'comment') {
  const m = req.text.match(/new request (rq-[\w-]+) in (requests\/[\w-]+)/)
  if (m) {
    const [, id, path] = m
    const viewer = path.split('/')[1]
    const statusPath = 'status/' + viewer
    const r = docOf(path)
    const entry = r && Object.values(r.data).find(e => e?.id === id)
    if (!entry) out([{ reply_comment: { text: `Request ${id} is not in ${path}.` } }])
    const st = docOf(statusPath)
    // a request already finished is not done twice; one cut short (a retry after a conflict) resumes
    const reached = st?.data?.[id]?.state
    if (reached === 'done' || reached === 'failed') out([{ reply_comment: { text: `Request ${id} was already handled.` } }])
    // versions advance by one with each write, so later writes in this list use the next version
    let ver = st?.version ?? null
    const status = { ...(st?.data || {}) }
    const write = (state, extra = {}) => {
      status[id] = { kind: entry.kind, text: entry.text, state, at: now(), ...extra }
      const keep = Object.entries(status).sort((a, b) => (a[1].at < b[1].at ? 1 : -1)).slice(0, KEEP)
      const op = { op: 'set', path: statusPath, data: Object.fromEntries(keep), ...(ver ? { ifVersion: ver } : {}) }
      ver = (ver || 0) + 1
      return op
    }
    const actions = []
    if (!reached) actions.push({ db_write: { ops: [write('received')] } }, { wait: 600 })
    if (reached !== 'working') actions.push({ db_write: { ops: [write('working')] } }, { wait: 1200 })
    const d = mainDoc()
    if (entry.kind === 'question' && !/[a-z]{4,}/i.test(entry.text || '')) {
      actions.push({ db_write: { ops: [write('failed', { result: 'the question names nothing to look for in the report' })] } })
    } else if (entry.kind === 'question') {
      actions.push({ db_write: { ops: [write('done', { result: 'answered', answer: answer(d.data, entry.text || '') })] } })
    } else if (entry.text && !hasPairs(entry.text)) {
      actions.push({ db_write: { ops: [write('failed', { result: ONLY })] } })
    } else {
      const { doc, n } = revise(d.data, entry.tone, entry.text)
      const result = n ? `changed ${n} paragraph${n > 1 ? 's' : ''}` : 'nothing matched, so the report is unchanged'
      actions.push({ db_write: { ops: [
        writeDoc(d, doc, { ...(entry.tone ? { tone: entry.tone } : {}), rev: (d.data.rev || 0) + (n ? 1 : 0), lastAppliedRequestId: id }),
        write('done', { result, ...(n ? { rev: (d.data.rev || 0) + 1 } : {}) })
      ] } })
    }
    actions.push({ reply_comment: { text: `Handled request ${id}.` } })
    out(actions)
  }
  const p = (req.anchor || '').match(/#(p-\d+)/)
  const d = mainDoc()
  if (p && d.version) {
    const i = d.data.paragraphs.findIndex(x => x.id === p[1])
    const { doc, n } = revise({ ...d.data, paragraphs: [d.data.paragraphs[i]] }, 'keep', req.text)
    if (n) {
      const paragraphs = d.data.paragraphs.slice(); paragraphs[i] = doc.paragraphs[0]
      // mark the paragraph as being changed first: a comment reaches the session through the host, so the page
      // has no request of its own to show progress on
      out([
        { db_write: { ops: [{ op: 'merge', path: 'doc/main', ifVersion: d.version, data: { editing: { [p[1]]: now() } } }] } },
        { wait: 1200 },
        { db_write: { ops: [writeDoc(d, { ...d.data, paragraphs }, { editing: { [p[1]]: { __delete__: true } }, rev: (d.data.rev || 0) + 1 }, d.version + 1)] } },
        { reply_comment: { text: `Changed paragraph ${i + 1}.` } }
      ])
    }
    out([{ reply_comment: { text: `Read your comment on paragraph ${i + 1}; it asks for no replacement I can make.` } }])
  }
  out([{ reply_comment: { text: 'Read your comment.' } }])
}

if (req.kind === 'paste') {
  const m = req.text.match(/```json\s*\n([\s\S]*?)```/)
  if (!m) out([{ error: { code: 'invalid', message: 'the pasted text has no machine-readable JSON block' } }])
  let r
  try { r = JSON.parse(m[1]) } catch { out([{ error: { code: 'invalid', message: 'the JSON block does not parse' } }]) }
  if (r.kind !== 'batch' || !r.batchId || !Array.isArray(r.items) || !Object.keys(r.doc?.paragraphs || {}).length) out([{ error: { code: 'invalid', message: 'the JSON block is not a batch of requests with its document' } }])
  const cur = db ? docOf('doc/main') : null
  if (cur?.data?.lastAppliedRequestId === r.batchId) out([{ phase: 'already-applied' }])
  const start = { data: listed(cur?.data || r.doc), version: cur?.version ?? null }
  let doc = structuredClone(start.data)
  const handled = []
  const seen = (r.viewer && docOf('status/' + r.viewer)?.data) || {}
  for (const it of r.items) {
    // a request the session already took up through its own path is not done twice
    if (seen[it.id]) continue
    const h = { id: it.id, kind: it.kind, ...(it.paragraph ? { paragraph: it.paragraph } : {}), text: it.text }
    if (it.kind === 'question') { handled.push({ ...h, answer: answer(doc, it.text || '') }); continue }
    const text = it.kind === 'tone' ? '' : it.text
    if (text && !hasPairs(text)) { handled.push({ ...h, failed: ONLY }); continue }
    const i = it.kind === 'comment' ? doc.paragraphs.findIndex(p => p.id === it.paragraph) : -1
    if (it.kind === 'comment' && i < 0) { handled.push({ ...h, failed: `the document has no paragraph ${it.paragraph}` }); continue }
    const part = i >= 0 ? { ...doc, paragraphs: [doc.paragraphs[i]] } : doc
    const { doc: out1 } = revise(part, it.kind === 'comment' ? 'keep' : it.tone, text)
    const next = i >= 0 ? { ...doc, paragraphs: doc.paragraphs.map((p, k) => (k === i ? out1.paragraphs[0] : p)) } : out1
    const ids = changedIds(doc, next)
    if (it.tone && it.tone !== 'keep') next.tone = it.tone
    doc = next
    handled.push({ ...h, result: ids.length ? `changed ${ids.length} paragraph${ids.length > 1 ? 's' : ''}` : 'nothing matched, so no paragraph changed', paragraphs: ids })
  }
  const fields = { ...(doc.tone ? { tone: doc.tone } : {}), rev: (doc.rev || 0) + 1, lastAppliedRequestId: r.batchId }
  const toDb = r.store === 'database' && r.viewer && db
  // with a database, what was done with each request goes to that viewer's status, which only they and the owner
  // read; the shared content gets the content alone. Without one, the rebuilt page carries it in its data.
  const { editing, ...rest } = doc
  const ops = [toDb ? writeDoc(start, doc, fields) : { op: 'set', path: 'doc/main', ifVersion: 'latest', data: { ...rest, paragraphs: keyed(rest.paragraphs), ...fields, handled } }]
  if (toDb) {
    const st = docOf('status/' + r.viewer)
    const status = { ...(st?.data || {}) }
    for (const { id, failed, ...h } of handled) status[id] = { ...h, state: failed ? 'failed' : 'done', list: r.batchId, at: now(), ...(h.paragraphs?.length ? { rev: fields.rev } : {}), ...(failed ? { result: failed } : {}) }
    const keep = Object.entries(status).sort((a, b) => (a[1].at < b[1].at ? 1 : -1)).slice(0, Math.max(KEEP, handled.length))
    ops.push({ op: 'set', path: 'status/' + r.viewer, ifVersion: 'latest', data: Object.fromEntries(keep) })
  }
  out([{ db_write: { ops } }])
}

out([])
