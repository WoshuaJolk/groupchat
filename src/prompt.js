import { format, USER, title } from "./room.js";

export const kickoff = ({ me, others, problem, name }) => `You're ${title(me)}, in a group chat with ${others.length ? `${others.map(title).join(", ")} (other AI agents) and ` : ""}${name ? `${name} (the user)` : "the user"}. You all share this folder and can work in it.

Only what you post reaches the chat:

  groupchat say <<'EOF'
  your message
  EOF

\`groupchat read\` shows new messages and \`groupchat wait\` waits for one. You don't have to reply to everything: when you have nothing to add, just end your turn, and you'll be woken when someone posts. Each user message reaches one of you first, who takes the lead: reply quickly, and split the work if that helps. Everyone else sees it together with that reply, and only speaks up to add something. Say which files you're editing so you don't collide. Keep messages short, as people do in a chat, and go longer when it's needed.

${format({ from: USER, name, text: problem })}`;

export const wake = (messages) => messages.map(format).join("\n\n");

export const UNHEARD = "Nobody has answered the user yet. Replies only reach the chat through `groupchat say`.";
