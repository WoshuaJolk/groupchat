// Stands in for Google's tools for Chrome, with a tab of the user's open.
import { createInterface } from "node:readline";

const pages = new Map([[1, "https://bank.example"]]);
let next = 2, selected = 1;
const list = () => `## Pages\n${[...pages].map(([id, url]) => `${id}: ${url}${id === selected ? " [selected]" : ""}`).join("\n")}`;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (!id) return;
  const { name, arguments: a } = params ?? {};
  if (name === "new_page") pages.set(selected = next++, a.url);
  if (name === "close_page") pages.delete(a.pageId);
  const result = method === "tools/list" ? { tools: [{ name: "new_page" }, { name: "resize_page" }] }
    : method === "tools/call" ? { content: [{ type: "text", text: name === "take_snapshot" ? pages.get(a.pageId) : list() }] } : { serverInfo: { name: "stub" } };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
