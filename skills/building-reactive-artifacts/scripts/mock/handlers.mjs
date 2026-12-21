// Agent handler. The mock server passes requests sent by the page to Claude into handle(req, ctx).
// Request (req): { id, kind, text, anchor, label, threadId, input, verb, modelTier }
//   kind: comment (sendToClaude or shell comment), sample (sample() call), paste (pasted instruction)
// Actions match MCP operations of the same name, so a real agent can use the same actions:
//   { db_write: { ops: [{ op: set | merge | update | delete, path, data, ifVersion }] } }
//   { reply_comment: { thread?, text } }      omitting thread uses the request's thread
//   { resolve_comment: { thread? } }
//   { answer: { text, truncated? } }          sample answer
//   { error: { code, message } }              sample failure (rate_limited, upstream_error, refused, etc.)
//   { wait: ms } / { phase: name }            delay for showing intermediate state, and a marker for captures
// Writing "latest" as ifVersion uses the version at that moment (simulates read-then-write; a shorthand for shorter scripts).
import { spawn } from 'node:child_process'

const matches = (pat, s) => pat == null || (pat instanceof RegExp ? pat.test(s || '') : typeof pat === 'function' ? pat(s) : String(s || '').includes(pat))

// (a) Return answers defined by the script. rules: [{ when: { kind, text, anchor }, do: actions | (req, view) => actions }]
// If no rule matches, reply with a short line for comment, or return a preset answer for sample.
export function scripted (rules = [], { name = 'scripted' } = {}) {
  const pick = req => rules.find(r => matches(r.when?.kind, req.kind) && matches(r.when?.text, req.text) && matches(r.when?.anchor, req.anchor))
  const fallback = req => req.kind === 'sample'
    ? [{ answer: { text: '(mock answer) ' + req.text.slice(0, 40) } }]
    : req.kind === 'comment' ? [{ reply_comment: { text: '(mock) Read your comment.' } }] : []
  const plan = async (req, view) => {
    const r = pick(req)
    if (!r) return fallback(req)
    return typeof r.do === 'function' ? r.do(req, view) : structuredClone(r.do)
  }
  return {
    name,
    plan,
    async handle (req, ctx) { await ctx.apply(await plan(req, ctx.db)) }
  }
}

// (b) Pass the request as JSON to an external command and apply the JSON actions it returns. A real agent CLI can sit behind it.
// stdin: { request, db: [{ path, data, version }] | null, attempt, error? }
// stdout: { actions: [...] } (a bare array also works)
// If db_write is rejected with version_mismatch, call again up to retries times with the error and the freshly read DB (earlier actions were already applied).
export function command (cmd, { cwd, env, retries = 3, timeout = 120000, name } = {}) {
  const call = input => new Promise((resolve, reject) => {
    const p = spawn(cmd, { shell: true, cwd, env: { ...process.env, ...(env || {}) }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''; let err = ''
    const t = setTimeout(() => { p.kill('SIGTERM'); reject({ code: 'timeout', message: `${cmd} did not finish within ${timeout} ms` }) }, timeout)
    p.stdout.on('data', b => { out += b })
    p.stderr.on('data', b => { err += b })
    p.on('close', code => {
      clearTimeout(t)
      if (code) return reject({ code: 'handler_failed', message: `${cmd} (exit code ${code}): ${err.trim().slice(0, 400)}` })
      try { const j = JSON.parse(out); resolve(Array.isArray(j) ? j : j.actions || []) } catch { reject({ code: 'handler_failed', message: `${cmd} output is not JSON: ${out.slice(0, 200)}` }) }
    })
    p.stdin.end(JSON.stringify(input))
  })
  const strip = req => ({ id: req.id, kind: req.kind, text: req.text, anchor: req.anchor ?? null, label: req.label || '', threadId: req.threadId ?? null, input: req.input, verb: req.verb, modelTier: req.modelTier })
  return {
    name: name || cmd,
    plan: (req, view) => call({ request: strip(req), db: view?.db === null ? null : view?.dump?.() ?? null, attempt: 1 }),
    async handle (req, ctx) {
      let error
      for (let attempt = 1; attempt <= retries + 1; attempt++) {
        const actions = await call({ request: strip(req), db: ctx.db.dump(), attempt, error })
        try { await ctx.apply(actions); return } catch (e) {
          if (e?.code !== 'version_mismatch' || attempt > retries) throw e
          error = { code: e.code, message: e.message, path: e.path }
          ctx.say('retry', `re-reading and retrying ${req.id} (attempt ${attempt + 1})`)
        }
      }
    }
  }
}
