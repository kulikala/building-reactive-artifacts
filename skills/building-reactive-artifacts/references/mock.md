# Trying the page on the mock

The mock stands in for the host and the session, so that the page's states, failures and fallback can be tried before it is published. `scripts/mock/server.mjs` serves the page with a stand-in `window.claude` (`db`, `comments` with the host's comment mode, `sample`, `user`) and passes what the page sends to Claude to a handler, which plays the session. It needs Node.js 20 or later and nothing else. The page needs no changes to run on it. Where the page needs something the mock lacks (see "Where the mock differs from the host"), change the mock, or copy its stand-in `window.claude` (`shim.js`) into the server that serves your page.

The control routes are listed at the top of `server.mjs`, the settings and faults in its `defaultConfig`, and the handler's input and output at the top of `handlers.mjs`. `scripts/mock/sample/` holds a page, a page module that embeds the database's document in the served page, and a stand-in session.

## What to try

- Each use case's normal flow, stopping at each state where the screen changes (`pauseAt`), because the session's answer otherwise arrives before the screen can be seen.
- The failures on the way: a refused write, an unreachable or late session, a full or deleted thread, a version conflict in the session's write, a late or missing capability, a view-only viewer, a viewer who is not the owner, and the page opened as a plain file.
- Levels 2 and 3 (SKILL.md), reached through each cause: the session unreachable (`wake`), a viewer who is not the owner, and no database (`--no-artifact`).
- The copy text: read it as an agent that has never seen the page and check that it could act on it. Then paste it to the handler and look at the result. With a database it appears on the open page; without one it appears after a reload, because the sample's page module serves the page with the database's document in its data, standing in for the rebuilt page.

While the mock waits at a state, the page's timers keep running, so the screen shows what the page did in the meantime.

## Where the mock differs from the host

The host's `describe_capabilities` is the contract; write pages to it. Where a page depends on one of these differences, report it as something to check on the host.

- `use()` returns `null` for any capability other than `db`, `comments`, `sample` and `user`.
- Missing: consent prompts, varying response times, usage limits, several viewers writing at once, several artifacts answered by one session, a comment that is accepted but never delivered, the host's own replies in a thread, and a real session's judgment.
- A handler's write may use `ifVersion: "latest"`, which the host refuses. Such a write slips past a `version_mismatch` fault, while the fault still counts as fired. To test a conflict, write with the version you read.
- `sample` answers are cached for five minutes per page load unless the call passes `cache: false`.
