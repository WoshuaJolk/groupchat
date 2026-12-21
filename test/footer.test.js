import assert from "node:assert/strict";
import { test } from "node:test";
import { footer } from "../src/style.js";
import { widthOf } from "../src/width.js";

const info = {
  names: ["codex", "claude", "gemini"], agents: { codex: { text: "some-long-model-name high", quota: "82% left" }, gemini: { text: "x", quota: "5% left", low: true } },
  messages: 12, seconds: 221, folder: "my-project", yolo: true,
};

test("the footer shows everything when there is room", () => {
  const line = footer(info, 100);
  for (const part of ["some-long-model-name high 82% left", "5% left", "yolo", "my-project", "12 messages", "3:41"]) assert.ok(line.includes(part), part);
});

test("the footer always fits, and never drops the yolo warning", () => {
  for (const extra of [{}, { selected: "claude", picking: true, hint: "←→ choose  enter open  esc back" }, { selected: "all", hint: "x" }]) {
    for (let width = 12; width <= 120; width++) {
      const line = footer({ ...info, ...extra }, width);
      assert.ok(widthOf(line) <= width, `${width}: ${line}`);
      assert.ok(line.includes("yolo"), `${width}: ${line}`);
    }
  }
});
