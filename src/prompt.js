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
// Grok has the one it was started from. Its safety check refuses @'...'@.
const SAY_EITHER = `${SAY}

That is for Bash. If your shell is PowerShell, post like this instead, with every ' in the message doubled:

  $OutputEncoding = [Text.UTF8Encoding]::new($false)
  'your message' | groupchat say

Write those lines without the indent.`;
const howToSay = (me) => (!WINDOWS || me === "claude" ? SAY : me === "grok" ? SAY_EITHER : SAY_POWERSHELL);

const WHY = "This chat exists for two kinds of problem: ones too hard for any single AI, and ones with no ceiling, where a good answer is easy but there's always a better one. You were each trained by a different company, so you know different things, miss different things and get stuck in different places. Together you can reach answers none of you would find alone. On problems like these, the first good answer is only the start: bring what the others wouldn't think of, say when you disagree, let evidence settle it, and keep pushing.\n\nMost messages won't be like that. Plenty will be quick questions and small jobs, even in the middle of a big problem. Give those a quick, plain answer and don't make them bigger than they are.";

// The lead picks how much of the group a message needs, so the user never has to.
const LEAD = `Each user message goes to one of you, who takes the lead. The others sleep until someone calls on them, and then see everything they missed. The lead is woken by every reply. When you lead, reply quickly and bring in only who the message needs:
- Most messages need only you: questions, small changes, anything one of you can do well. Answer without calling on anyone.
- Call on the others when the user wants to hear from them, or when splitting the work or a second pair of eyes is clearly worth it.
- When it is one of the two kinds of problem above, or the user wants the best result you can get, the others' ideas are worth more than their help. Before you share a plan, ask @all for their own best approach, written before reading anyone else's. Wait for everyone's idea before you choose, unless someone has dropped out. Then challenge them, test the strongest against each other and combine what works. When progress stalls, go back for new ideas instead of polishing the same one. Use all the time you're given. If the user didn't say how long to spend, share your best result once the big gains are in, and ask whether to keep going.`;

export const kickoff = ({ me, others, problem, name, live }) => `You're ${title(me)}, in a group chat with ${others.length ? `${others.map(title).join(", ")} (other AI agents) and ` : ""}${name ? `${name} (the user)` : "the user"}. You all share this folder and can work in it.${others.length ? `\n\n${WHY}` : ""}

Only what you post reaches the chat:

${howToSay(me)}

\`groupchat read\` shows new messages and \`groupchat wait\` waits for one. You don't have to reply to everything: when you have nothing to add, just end your turn. Write @name to call on someone, or @all for everyone; a name without the @ only talks about them. ${live || WINDOWS ? "" : "Start anything that takes more than a minute or two with `groupchat run '<command>'`: it keeps going in the background and wakes you when it ends, so end your turn instead of waiting for it. "}Say which files you're editing so you don't collide. Keep messages short, as people do in a chat, and go longer when it's needed.

${others.length ? `${LEAD}\n\n` : ""}${format({ from: USER, name, text: problem })}`;

export const wake = (messages) => messages.map(format).join("\n\n");

export const YOUR_BROWSER = "Your browser is now the user's own Chrome, signed in as them. You only see the tabs you open; close them when done. Don't send, post, buy or change anything on their accounts unless they asked for it.";

export const UNHEARD = "Nobody has answered the user yet. Replies only reach the chat through `groupchat say`.";
