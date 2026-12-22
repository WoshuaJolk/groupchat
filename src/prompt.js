import { format, USER, title } from "./room.js";

export const kickoff = ({ me, others, problem, name, live }) => `You're ${title(me)}, in a group chat with ${others.length ? `${others.map(title).join(", ")} (other AI agents) and ` : ""}${name ? `${name} (the user)` : "the user"}. You all share this folder and can work in it.

Only what you post reaches the chat:

  groupchat say <<'EOF'
  your message
  EOF

\`groupchat read\` shows new messages and \`groupchat wait\` waits for one. You don't have to reply to everything: when you have nothing to add, just end your turn, and you'll be woken when someone posts. Write @name to call on someone, or @all for everyone; a name without the @ only talks about them. Each user message reaches one of you first, who takes the lead: reply quickly, and split the work if that helps. Everyone else sees it together with that reply, and only speaks up to add something. ${live ? "" : "Start anything that takes more than a minute or two with `groupchat run '<command>'`: it keeps going in the background and wakes you when it ends, so end your turn instead of waiting for it. "}Say which files you're editing so you don't collide. Keep messages short, as people do in a chat, and go longer when it's needed.

${format({ from: USER, name, text: problem })}`;

export const wake = (messages) => messages.map(format).join("\n\n");

export const YOUR_BROWSER = "Your browser is now the user's own Chrome, signed in as them. You only see the tabs you open; close them when done. Don't send, post, buy or change anything on their accounts unless they asked for it.";

export const UNHEARD = "Nobody has answered the user yet. Replies only reach the chat through `groupchat say`.";
