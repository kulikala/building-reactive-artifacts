# building-reactive-artifacts

building-reactive-artifacts is a skill that helps your coding agent, such as Claude Code, build Claude artifact pages that people act on and that show the agent's response while they stay open. An artifact is a web page that Claude hosts on claude.ai, with a small database and comment threads of its own.

On such a page a viewer can choose options, type instructions, comment on any spot, press buttons that start the agent's work, and ask the agent questions. The page shows the agent's progress and result without being reloaded.

## How it works

1. The viewer acts, and the page saves the request in the artifact's database.
2. The page posts a comment addressed to Claude that names the request. The comment wakes the agent session of the artifact's owner, who published the page.
3. The session reads the request, does the work and writes the result to the database.
4. The open page receives the change and updates itself.

Only the owner's own comments wake the session. A request from anyone else, or one sent while no session answers, stays on the page: the viewer copies the waiting requests as one text and pastes it into an agent, or sends it to the owner. A page opened as a plain HTML file also keeps the requests for copying, and the agent rebuilds the page with the results.

A viewer's requests and the answers to them are kept apart from the page's own data, and only that viewer and the owner can read them.

The skill also contains a mock, a local stand-in for the artifact's database, comments and agent session, on which your agent tries the page in a browser before you open it. The mock has no dependencies, and you can build it into your own server.

## Example

The skill includes a sample page: a short report beside a panel where the viewer picks a tone, asks for an edit or asks a question. After the viewer asks for an edit, the panel shows each step:

```text
Your request: Replace "checked" with "verified"
Saving your request…
Saved. Calling the session…
Sent. Waiting for the session to pick it up
The session picked it up
The session is working on it
Done: changed 3 paragraphs
```

The changed paragraphs are then highlighted in the report.

## Supported environments

| Environment | Status |
|---|---|
| Claude Code 2.1.353 on macOS, with tools that publish artifacts and read and write their databases and comments | Tested with the sample page: on the mock in headless Chrome, and by hand through a published artifact, with the owner sending the requests |
| Claude Code on Linux or Windows | Expected to work, not tested |
| Other agents that read skills | The page and session guidance applies where the agent can publish artifacts with a database and comments. Not tested |
| Claude apps (claude.ai on the web, desktop and mobile) and Cowork | Not tested. The mock needs a shell, Node.js and a browser |

## Requirements

- For pages that reach the agent: an agent that can publish Claude artifacts, declare their `db`, `user` and `comments` capabilities (the database, the viewer's identity and comments), read and write their databases, and be woken by comments sent to Claude on them. The skill does not provide these tools; check that your agent lists them before you ask for such a page. Waking a local Claude Code session by comments is a recent feature, confirmed in Claude Code 2.1.353; if the session is not woken, check which version of Claude Code runs it.
- For the mock: Node.js 20 or later, and a way for your agent to control a browser, such as a browser automation tool it already has. The mock installs nothing. Without them your agent still builds the page, and tells you that its steps were not tried.

## Installation

Use one method only, so the skill is not installed twice. In Claude Code, method 4 is the simplest. Methods 1 to 3 install the same skill with other tools; methods 4 and 5 install it as a plugin, a package that holds the skill.

| Method | For | Installs into | Needs |
|---|---|---|---|
| 1. `npx skills add` | Claude Code or another agent that reads skills | Your home folder, so the skill works in every project | Node.js |
| 2. `gh skill install` | Claude Code or another agent that reads skills | Your home folder | The GitHub CLI |
| 3. `npx openskills install` | Claude Code or another agent that reads skills | The current repository only | Node.js |
| 4. Claude Code plugin | Claude Code | Your home folder | Claude Code |
| 5. Claude apps and Cowork | claude.ai on the web and desktop, the mobile apps and Cowork | Your Claude account | A Claude account |

<details>
<summary>1. <code>npx skills add</code></summary>

Install the skill with the [`skills` CLI](https://github.com/vercel-labs/skills):

```sh
# Install
npx skills add kulikala/building-reactive-artifacts --skill '*' -g

# Update
npx skills update -g
```

`--skill '*'` selects every skill in the repository, and `-g` installs into your home folder.

</details>

<details>
<summary>2. <code>gh skill install</code></summary>

Install the skill with the GitHub CLI's `gh skill` command (a preview feature):

```sh
# Install
gh skill install kulikala/building-reactive-artifacts --all --scope user

# Update
gh skill update --all
```

`--all` selects every skill in the repository, and `--scope user` installs into your home folder.

</details>

<details>
<summary>3. <code>npx openskills install</code></summary>

Install the skill into the current repository with [OpenSkills](https://github.com/numman-ali/openskills), which also lists it in the repository's `AGENTS.md`:

```sh
# Install and list in AGENTS.md
npx openskills install kulikala/building-reactive-artifacts -y
npx openskills sync -y

# Update and list in AGENTS.md
npx openskills update
npx openskills sync -y
```

`-y` skips the prompts.

</details>

<details>
<summary>4. Claude Code plugin</summary>

In Claude Code, run these two commands. The first registers the building-reactive-artifacts repository as a plugin marketplace; the second installs building-reactive-artifacts from it.

```text
/plugin marketplace add kulikala/building-reactive-artifacts
/plugin install building-reactive-artifacts@building-reactive-artifacts
```

To update, run these in a terminal, then restart Claude Code:

```sh
claude plugin marketplace update building-reactive-artifacts
claude plugin update building-reactive-artifacts@building-reactive-artifacts
```

</details>

<details>
<summary>5. Claude apps and Cowork</summary>

In claude.ai on the web or in the desktop app, open **Customize > Plugins**, choose **Add > Add marketplace**, enter `kulikala/building-reactive-artifacts`, and install building-reactive-artifacts. The building-reactive-artifacts plugin is then available in the mobile apps and Cowork on the same account.

</details>

## Usage

Describe the page you want to your agent, in your own words, and say that viewers' actions should reach the agent. Before building, the agent asks you:

- which session answers the page: by default the session that publishes it;
- the requests the page sends, and what the agent does for each;
- who may send requests, and who may see each viewer's requests and answers;
- whether questions go to the agent session, or are answered on the page by Claude, called from the page itself, which sees only what the page sends it and not the session's context.

The agent then builds the page, tries it on the mock, publishes it, and tells you what it could not check on claude.ai itself.

## License

[MIT](LICENSE)
