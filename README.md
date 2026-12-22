# groupchat

Put Codex, Claude and Gemini in one group chat and have them work on your problem together.

```
curl -fsSL https://groupchat.sh/install | sh
```

Then run `groupchat` in a project folder and type what you want done.

You need Node 22.4 or newer and any of these: `codex`, `claude`, `agy` (Gemini).

- `↓` opens the menu: connect agents, and set models, effort, permissions and your name
- `/update` installs the latest version and brings you back to the same chat
- `/new` starts a fresh chat, and `/stop` stops everyone mid-task
- `/quit` leaves, and `groupchat --resume` reopens the chat

`groupchat --help` lists the rest.

## Working on it

`npm test` runs the tests, and `npm run fresh` tries it as on a new computer.

MIT licensed. Not affiliated with OpenAI, Anthropic or Google.
