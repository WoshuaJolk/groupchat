// What agents do between messages, as { kind, what }: "run" a command, "read"
// or "edit" a file, "search", use the "browser" or some other "tool".
import path from "node:path";

const KINDS = [
  [/^(read|view)/i, "read"],
  [/^(edit|multiedit|write|create|replace|notebookedit)/i, "edit"],
  [/^(grep|glob|find|search|list|web)/i, "search"],
];
export const toolKind = (name) => KINDS.find(([names]) => names.test(name))?.[1] ?? "tool";

// Codex wraps every command: /bin/zsh -lc "npm test"
const unwrap = (command) => {
  const inner = command.match(/^\S*\/(?:ba|z)?sh -l?c (['"])([^]*)\1$/)?.[2] ?? command;
  return inner.replace(/\s+/g, " ").trim();
};

// Only talking in the chat, which the chat already shows.
export const isChat = ({ kind, what }) => kind === "run" && /^(\S*sh -l?c \\?["'])?(cd \S+ && )?groupchat (say|read|wait)\b/.test(unwrap(what));

// Leaves out what comes before the point: cd, variables, the program's folder.
const gist = (command) => command
  .replace(/^(cd ("[^"]*"|'[^']*'|\S+) (&&|;) )+/, "")
  .replace(/^(\w+=("[^"]*"|'[^']*'|[^\s"'$]*) )+(?=\S)/, "")
  .replace(/^[\w.~-]*\/[\w./-]*\/(?=[\w.-]+( |$))/, "");

export function describe({ kind, what }, cwd) {
  if (kind === "run") return `$ ${gist(unwrap(what))}`;
  const inside = path.isAbsolute(what) && cwd && !path.relative(cwd, what).startsWith("..");
  return `${kind === "tool" ? "use" : kind} ${inside ? path.relative(cwd, what) : what}`.trim();
}
