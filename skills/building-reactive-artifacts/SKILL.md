---
name: building-reactive-artifacts
description: Builds an artifact page whose viewers' choices, instructions, comments, button presses and questions reach the agent session, and whose open copy shows the response. Where no session answers, the page collects the requests into one text to paste into an agent. Use when asked for an artifact or HTML page that collects input for the agent, starts the agent's work from a button, answers viewers' questions through the agent, or updates when the agent changes something. Not for a page that only displays content or works entirely in the browser.
---

# Building reactive artifacts

Build a page on which viewers act and the agent session responds, with the response appearing on the page they have open, and brief the session that answers it.

The page offers all three levels and, at each moment, uses the highest that works for the viewer:

1. **The session answers.** The page saves each action in the artifact's database, then sends a comment to Claude that only names the request. The comment wakes the session; the session reads the request from the database, records that it received it, does the work and writes the result back. The page listens to the database and updates in place.
2. **The database works, but no session answers.** The page saves the requests in the database and lists them. The viewer copies the whole list at once and pastes it into an agent session, which writes the results to the database, where the open page shows them.
3. **No database**, as when the page is opened as a plain file. The page keeps the requests in the browser and lists them the same way. The agent that gets the pasted list rebuilds the page with the results in the data the page carries in its HTML, and the rebuilt page shows them.

Levels 1 and 2 need the `db` and `user` capabilities, and level 1 also needs `comments` and an open, uninterrupted session of the artifact's owner that published the artifact or subscribed to its comments with `watch`. The host's `describe_capabilities` and the claude-artifacts `guide` are authoritative where they differ from this skill. Waking a local Claude Code session by comments is a recent feature; what this skill describes was confirmed in Claude Code 2.1.353. When the session is not woken, or the host behaves differently from this skill's references, suspect a change between Claude Code versions before changing the page. Where the host offers no artifact database, the page offers only level 3.

## Constraints

- **State lives in the database.** Publish the page again only when its code changes: a republish reloads every open copy and loses what viewers typed.
- **Requests stay apart from the page's own data**, what the page stores for its purpose. Requests, choices and statuses use collections of their own and never share a document or an access rule with that data. The shared content is the part of the page's data that requests change and every viewer may read: the session writes the changed content there, but no viewer's request text, results or answers. Requests do not go under `data/users/`, where each document is readable only by its own user, so the session could not read other viewers' requests.
- **Requests are a fixed set of kinds, each with a bounded action**, because the session acts on them with the owner's authority.
- **The viewer and the session never write the same request, choice or status document**, so that a viewer cannot mark their own request done and neither side overwrites the other. Where viewers also edit the shared content directly, every writer writes it with the database version it read, reads again on a mismatch, and raises the content's revision, so that a pasted list made from older content is detected.
- **Only the session's status shows that a request was received.** The host accepting a comment does not. When no status arrives within the receipt wait after a request is sent (default in `references/page.md`), or no session can be reached, the page falls to level 2. It returns to level 1 if the status arrives later. A viewer who is not the owner starts at level 2, because only the owner's own comments wake the session, and the page tells them that their requests wait for the owner's session.
- **At levels 2 and 3, nothing the viewer can do on the page is lost.** Every kind of request, comments on parts of the content included, is taken by the page itself, kept until an agent handles it, and copied in one text that an agent can carry out without seeing the page.
- **Every action gets an immediate response on screen**, the viewer can tell each state apart until the result arrives, and notices the result wherever on the page they are.

## Settle with the user before building

Which session answers; the request kinds and what each does; who may send requests, and who may see whose requests and answers; whether questions go to the session (the default) or to `sample` on the page, labelled as such and never used as a silent fallback.

## Done when

1. Each use case and its failure paths work on the bundled mock.
2. You have looked at the screenshot of every intermediate state and fixed what reads poorly. A passing scenario does not show that the screen reads well.
3. On the real host, the declaration and rules read back as intended, one request completes the round trip, and a second viewer cannot read another viewer's documents.

Tell the user which mock differences the page depends on. Give the answering session `references/session.md`, as its text where that session does not have this skill, with the page's contract, which you write: the artifact, the documents, their fields and values, the request kinds, and who may send what. When fixing stops making progress, or the effort the work allows is spent, stop and report what still fails.

## References

| Read | When |
|---|---|
| [references/page.md](references/page.md) | Designing the page, including the host behavior it depends on |
| [references/session.md](references/session.md) | Answering the page, or briefing the session that will |
| [references/mock.md](references/mock.md) | Trying the page on the mock |
| `scripts/mock/sample/` | A working page and a stand-in session, for the protocol rather than the look |
