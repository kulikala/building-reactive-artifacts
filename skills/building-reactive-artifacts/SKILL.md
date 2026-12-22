---
name: building-reactive-artifacts
description: Builds an artifact page whose viewers' choices, instructions, comments, button presses and questions reach the agent session, and whose open copy shows the response. Where no session answers, the page collects the requests into one text to paste into an agent. Use when asked for an artifact or HTML page that collects input for the agent, starts the agent's work from a button, answers viewers' questions through the agent, or updates when the agent changes something. Not for a page that only displays content or works entirely in the browser.
---

# Building reactive artifacts

Build a page on which viewers act and the agent session responds on the page they have open, and brief the session that answers it.

The page offers all three levels and, at each moment, uses the highest that works for the viewer:

1. **The session answers.** The page saves each action as a request in the artifact's database, then sends a comment to Claude that only names the request. The comment, which has to be the artifact owner's, wakes the session, which reads the request, records that it received it, does the work and writes the result to the database. The page listens to the database and updates in place.
2. **The database works, but no session answers.** The page lists the saved requests. The viewer copies the whole list at once and pastes it into the owner's agent session, or sends it to the owner to paste, and the session writes the results to the database.
3. **No database**, as when the page is opened as a plain file or the host offers none. The page keeps the list in the browser, and the agent that gets it rebuilds the page with the results in the data the page carries in its HTML.

Levels 1 and 2 need the `db` and `user` capabilities. Level 1 also needs `comments` and an open, uninterrupted session of the artifact's owner that published the artifact or subscribed to it with `watch`.

Before designing, read `describe_capabilities` for these, `db` with its types. It is authoritative where it differs from this skill. Waking a local Claude Code session by comments is a recent feature, confirmed in Claude Code 2.1.353: when the session is not woken, or the host behaves differently from the references, suspect a change between Claude Code versions before changing the page.

What stands behind the page can be a tool you build, not only an agent working through each request by hand: scripts can carry out the steps, take the branches and prepare the status updates, and the session starts them and writes what they prepare to the database.

## Constraints

- **The database carries all state; the comment only wakes the session.** Only the session's status shows that a request was received; neither the host accepting the comment nor anything in its thread does. Where there is a database, publish the page again only when its code changes, because a republish reloads every open copy and loses what viewers typed.
- **Each request, choice and status document has one writer**, the viewer or the session, so that a viewer cannot mark their own request done and neither side overwrites the other. The shared content is the part of the page's data that requests change and every viewer may read. Whoever writes the shared content raises the shared content's revision, so that a pasted list made from older content is detected.
- **Requests stay apart from the page's own data**, in collections and under access rules of their own, and no viewer's request text, result or answer goes into the shared content. Requests do not go under `data/users/`, which the session, acting as the owner, cannot read.
- **Requests are a fixed set of kinds, each with a bounded action**, because the session acts on them with the owner's authority.
- **A request that no session acknowledges can be copied, and none is lost.** When no status arrives within the receipt wait (default in `references/page.md`), or no session can be reached, the page falls to level 2, and returns to level 1 if the status arrives later. At levels 2 and 3 the page itself takes every kind of request, comments on parts of the content included, keeps each until an agent handles it, and copies them all in one text that an agent can carry out without seeing the page.
- **Every action gets an immediate response on screen**, the viewer can tell each state apart until the result arrives, and notices the result wherever on the page they are.

## Settle with the user before building

Which session answers; the request kinds and what each does; who may send requests, and who may see whose requests and answers, which also decide the permission to share the artifact at ("Sharing" in `references/page.md`); whether questions go to the session (the default) or to `sample` on the page, labelled as such and never used as a silent fallback.

## Done when

1. Each use case and its failure paths work on the bundled mock.
2. You have looked at a screenshot of every intermediate state and fixed what reads poorly, which a passing scenario does not show.
3. On the real host, the declaration and rules read back as intended, one request completes the round trip, and a second viewer cannot read another viewer's documents.

Tell the user which mock differences the page depends on. Give the answering session `references/session.md`, as its text where that session does not have this skill, with the page's contract, which you write: the artifact, the documents, their fields and values, the request kinds, the scripts that carry them out, and who may send what. When fixing stops making progress, or the effort the work allows is spent, stop and report what still fails.

## References

| Read | When |
|---|---|
| [references/page.md](references/page.md) | Designing the page, including the host behavior it depends on |
| [references/session.md](references/session.md) | Answering the page, or briefing the session that will |
| [references/mock.md](references/mock.md) | Trying the page on the mock |
| `scripts/mock/sample/` | A working page and a stand-in session, for the protocol rather than the look |
