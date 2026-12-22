# The page

## Documents

The sample page uses this layout; a page that uses other names gives them in its contract.

| Document | Written by | Holds |
|---|---|---|
| `requests/<viewer id>` | that viewer | their unfinished requests, keyed by request id; the page removes one after its status turns done or failed |
| `choices/<viewer id>` | that viewer | their selections |
| `status/<viewer id>` | the session | for their latest few requests, keyed by request id: the text, the state, the result or answer, and the revision the request gave the shared content; for a pasted request, also the parts it changed and the id of its list |
| shared content | the session, and viewers where the page lets them edit it | the content, its revision, and the id of the last request or list applied |

Without a database, the data embedded in the page's HTML holds the shared content and what was done with each request of the last pasted list.

Key the parts of the shared content by id in an object, so that a change writes only the parts it changes: a merge replaces an array whole. Where one document cannot hold the content, give each part its own document, which carries the revision at which it last changed, and list all those revisions in the document that holds the content's revision. The documents reach the page separately: the content has reached a revision only when every part held by the page is at its listed revision.

Everyone who can open the artifact can read its assets, whatever the database's access rules.

## Sharing

The permission the artifact is shared at decides what works for a viewer. Tell the user which one the viewers need: inside the owner's organization, Contributor is enough to send requests; an Editor can also publish the page and change its access rules.

| Viewer | What works |
|---|---|
| The artifact's owner | Everything; only this person's comments wake the session |
| In the owner's organization, a Contributor, an Editor or a person given Owner in the share menu; outside it, an Editor | Level 2 (SKILL.md): the page sends no comment, and tells them that their requests wait for the owner's session |
| Anyone else who is signed in | Reading the shared content and their own status. They cannot write the database, so the page keeps their requests in the browser, as at level 3, for them to copy and send to the owner, or, where they are not meant to send any, takes none and says so |
| Not signed in | Level 3, with the content as it was when the page was last published |

A person given Owner in the share menu is not the artifact's owner: `isOwner()` is false for them.

Declare access rules that hold at every permission. Each viewer reads and writes their own requests and choices and reads their own status; everyone reads the shared content; everything else, and writing the shared content unless viewers edit it, needs the level `owner`. With `admin` instead, Editors and people given Owner in the share menu could read other viewers' requests and mark them done.

## Requests

- The page gives each request an id, and the same id appears in the comment, the status, the shared content's last applied request and the copy text, so that the session handles it once whichever way it arrives.
- The status and the shared content may reach the page separately. When a status turns done while the page is open, show the result once the content the page holds is at the revision the status names, or later. That the revision has risen since sending proves nothing, because other requests raise it too.
- At levels 2 and 3, every control adds to one list that the viewer can review, remove from and copy whole, and the content shows which of its parts have a comment on it. The list is the viewer's requests document where they may write the database, and elsewhere the browser's storage under a key that includes the artifact's id. Copying does not empty it: a request leaves when its status, or without a database the data in the page's HTML, shows it as handled.
- Default waits: 90 s for the receipt, because the session may be busy with another turn; 10 s for `use("db")`, which can take a minute to return `null`; 30 s for `sendToClaude`. Let tests shorten them.
- Use one comment thread per visit, and start a new one when the host reports it full or gone. The host may post an automatic reply in it before the session acts.

The copy text must work for an agent that has never seen the page:

- It names the artifact, the viewer's id, the ids of the list and of each request, and the content's revision, and says where to write the results: the database, or the data in the page's HTML.
- It gives every request on the list, in words and as a JSON block, with the earlier questions and answers where a question may follow one.
- A viewer who is not the owner sends it to the owner, because their own agent cannot write the owner's database.
- The clipboard can be refused inside the artifact's frame, so the text also stands in a selectable field.

## Questions and answers

Viewers read an answer and ask again, so the latest few questions stay readable with their answers, where they were asked, across reloads.

- Where one request carries several messages, give each an id of its own. A question about a part of the content names that part, and its answer still shows when the part is gone.
- The question's text leaves the requests document with the finished request, so the session copies it into the status. A page that keeps the text itself keeps it readable only by that viewer and the owner, and apart from the unfinished requests, which the session would take it for.
- Judge what was sent and answered from the documents, not from the page's memory, which a reload clears: the same question would go twice. Send a text that stays in its field again only when the viewer has changed it.
- A revised failed question goes under a new id, because the session skips a failed one.

## Pitfalls

- Answers and updates arrive while the viewer reads or types. Redraw only what changed, and keep what the viewer has opened, typed and marked as read, and their place on the page. Apply an arriving choice only when its control has no focus and the snapshot has no pending writes; otherwise an older value overwrites the viewer's change.
- The host wraps the page in its own document, and an import map placed after any module script or preload is refused. Put it before every module.
