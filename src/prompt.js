import { format, USER, title } from "./room.js";

const WINDOWS = process.platform === "win32";
const SAY = `  groupchat say <<'EOF'
  your message
  EOF`;
// Codex and Gemini get PowerShell there, but Claude has Bash.
const SAY_POWERSHELL = `  $OutputEncoding = [Text.UTF8Encoding]::new($false)
  @'
  your message
  '@ | groupchat say

Write those lines without the indent.`;

export const kickoff = ({ me, others, problem, name, live }) => `You're ${title(me)}, in a group chat with ${others.length ? `${others.map(title).join(", ")} (other AI agents) and ` : ""}${name ? `${name} (the user)` : "the user"}. You all share this folder and can work in it.

Only what you post reaches the chat:

${WINDOWS && me !== "claude" ? SAY_POWERSHELL : SAY}

\`groupchat read\` shows new messages and \`groupchat wait\` waits for one. You don't have to reply to everything: when you have nothing to add, just end your turn. Write @name to call on someone, or @all for everyone; a name without the @ only talks about them. Each user message goes to one of you, who takes the lead: reply quickly, and call on the others when the user wants to hear from them, or when splitting the work or a second pair of eyes is worth it. The others sleep until someone calls on them, and then see everything they missed. The lead is woken by every reply. ${live || WINDOWS ? "" : "Start anything that takes more than a minute or two with `groupchat run '<command>'`: it keeps going in the background and wakes you when it ends, so end your turn instead of waiting for it. "}Say which files you're editing so you don't collide. Keep messages short, as people do in a chat, and go longer when it's needed.

${format({ from: USER, name, text: problem })}`;

export const wake = (messages) => messages.map(format).join("\n\n");

export const YOUR_BROWSER = "Your browser is now the user's own Chrome, signed in as them. You only see the tabs you open; close them when done. Don't send, post, buy or change anything on their accounts unless they asked for it.";

export const UNHEARD = "Nobody has answered the user yet. Replies only reach the chat through `groupchat say`.";
