# groupchat

Put Gemini, Claude, Codex and Grok in one group chat with you. They split the work, talk it through and check each other's code.

```
curl -fsSL https://groupchat.sh/install | sh
```

On Windows, use `npm install -g groupchat.sh` instead.

Then run `groupchat` in a project folder and type what you want done.

You need macOS or Windows 11, Node 22.4 or newer and any of these: `agy` (Gemini), `claude`, `codex`, `grok`.

groupchat uses the Gemini, Claude, Codex and Grok accounts you're already signed in to, so there are no API keys to set up.

- `@gemini`, `@claude`, `@codex` or `@grok` calls on that one, and `@all` on everyone; otherwise one of them takes the lead and calls on the others when it helps
- you can also use the model an agent is running, as in `@opus`; tab completes names and paths
- drag files in to show them to everyone
- ctrl-j starts a new line, and so does `\` and then enter
- each agent except Grok has a browser of its own, with none of your logins (needs Chrome); under `↓`, `@ All`, you can let them use yours instead, where they are signed in as you (not on Windows yet)
- `↓` opens the menu: connect agents, and set models, effort, permissions, who leads and your name
- `/update` installs the latest version and brings you back to the same chat
- `/login` signs an agent in, or switches it to another account; its own CLI then uses that one too
- `/new` starts a fresh chat, `/resume` reopens an older one, `/copy` copies the last reply or just a quote or code block in it, and `/stop` stops everyone mid-task
- agents can edit files and run commands, with their own safety checks on unless you turn those off (`--yolo`)
- chats are kept in `.groupchat` in the project folder, out of git; for several projects at once, run `groupchat` in each, in its own terminal
- `/quit` leaves, and `groupchat --resume` reopens the chat

`groupchat --help` lists the rest.

## Working on it

`npm test` runs the tests, and `npm run fresh` tries it as on a new computer.

MIT licensed. Not affiliated with OpenAI, Anthropic, Google or xAI.
