# The page

## Documents

Split documents by writer. The sample page uses the layout below; where the page's own data already uses one of its collection names, choose another and name it in the page's contract.

| Document | Written by | Holds |
|---|---|---|
| `requests/<viewer id>` | that viewer | that viewer's requests not yet finished, keyed by request id; the page removes one after its status turns done or failed |
| `choices/<viewer id>` | that viewer | that viewer's selections |
| `status/<viewer id>` | the session | the text, state, and result or answer of that viewer's latest few requests, keyed by request id; for a pasted request, also the parts it changed and the id of its list |
| shared content | the session, and viewers where the page lets them edit it directly | the content, its revision (a number every writer raises with each change), and the id of the last request or list applied |

Without a database, the data embedded in the page's HTML holds the shared content and, for the last pasted list, what was done with each request in it.

Each viewer reads only their own documents; the owner, as whom the session acts, reads all of them. Keep each document to the latest state, so that it stays within the database's size limit.

## Requests

- `user.isOwner()` tells the page whether the viewer is the owner. For anyone else, skip the comment, which would not wake the session.
- A request carries an id that the page makes. The id appears in the comment, the status, the shared content's last applied request and the copy text, so that the session can skip a request it has already applied.
- The status and the shared content are written together but may reach the page separately. When a status turns done while the page is open, for a request that changes the shared content, show the result once the shared content shows the request, or for a pasted request its list, as last applied, or has a higher revision than when the request was sent. A status already done when the page loads is done. Timestamps cannot decide this, because they come from different machines' clocks.
- When no session answers (levels 2 and 3 in SKILL.md), every control adds to one list of requests instead of sending them, and the viewer can review, remove and copy them all at once. Comments on parts of the content go on the list too, and the content shows which parts have one. The list is the viewer's requests document where there is a database. Where there is none, it is the browser's storage under a key that includes the artifact's id, so a reload keeps it. Copying does not empty the list: a request leaves it when its status is done or failed, or, without a database, when the data in the page's HTML records it as handled.
- Defaults: the receipt wait is 90 s, because the session may be busy with another turn. The wait for `use("db")` is 10 s, because `use()` can take a minute to return `null`. The wait for `sendToClaude` itself is 30 s, so that a control does not stay off when the host does not answer. Use one comment thread per visit, and start a new one when the host reports the thread full or gone. Keep these values in the page's data so that tests can shorten them.

## Questions and answers

Viewers ask, read the answer and ask again, so the latest few questions stay readable with their answers, where they were asked, across reloads.

- Where one request carries several messages, each needs an id of its own within the request, and the session answers each under its id. A question about a part of the content names that part. When that part is gone from the content, the page still shows the answer.
- The question's text leaves the requests document with the finished request, so the session copies it into the status. A page that keeps the text itself keeps it where only that viewer and the owner can read it, and apart from the unfinished requests, so that the session does not take it for a new one.
- Decide which questions were sent and answered from the requests and status documents, not from the page's memory: a reload clears it, and the same question goes twice. Where a field keeps its text after sending, send that text again only when the viewer has changed it.
- Let the viewer revise a failed question and send it under a new id: the session skips an id whose status is failed.

## Pitfalls

- Answers and content updates arrive while the viewer reads or types. Redraw only what changed, and keep what the viewer has opened, typed and marked as read, and their place on the page.
- When a snapshot of a choice arrives, apply it only if the control does not have focus and the snapshot has no pending writes. Otherwise an older value overwrites the viewer's change.
- The clipboard can be refused inside the artifact's frame. Show the copy text in a selectable field next to the Copy button.
- The copy text must work for an agent that has never seen the page. It names the artifact, the id of the list and of each request in it, and the content's revision. It says where to write the results: the database, or the data in the page's HTML when there is none. It gives every request on the list, in words and as a JSON block, not only those added since the last copy. For a question that may follow an earlier one, it also gives the earlier questions and answers. It uses no screen positions and leaves no value unfilled. A viewer who is not the owner sends the text to the owner, because their own agent cannot write the owner's database.
- With no `window.claude`, the page is open as a plain HTML file: start at level 3 (SKILL.md).
- The host wraps the page in its own document, so an import map placed after any module script or preload is refused and bare imports fail. Put the import map before every module.

## Host behavior

The points below were confirmed in Claude Code 2.1.353 and may differ in other versions (SKILL.md).

- With the full `comments` declaration (not `composer_only`), the page has no `onSendToClaude` hook, so it cannot intercept a comment sent to Claude: every such comment reaches the session.
- When a comment is sent to Claude, the host may post an automatic reply in its thread before the session acts. The session may not see a thread that the page started. Show receipts and results from the database, never from a thread.
