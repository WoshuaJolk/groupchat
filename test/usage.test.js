import assert from "node:assert/strict";
import { test } from "node:test";
import { describeContext, describeQuota, summary } from "../src/usage.js";

const meter = (quota, context = null) => ({ quota, context, checkedAt: 1 });

test("the tightest limit leads", () => {
  const m = meter([{ left: 0.79, period: "this week" }, { left: 0.08, period: "for 5 hours" }]);
  assert.deepEqual(summary(m), { text: "8% left", low: true });
  assert.equal(describeQuota(m), "8% left for 5 hours  ·  79% left this week");
});

test("context shows in the bar only once it is filling up", () => {
  assert.equal(summary(meter([], { used: 100_000, window: 1_000_000 })).text, "");
  assert.equal(summary(meter([], { used: 700_000, window: 1_000_000 })).text, "context 70%");
});

test("nothing is made up when a CLI does not report it", () => {
  assert.equal(describeContext(meter([], { used: 38_000 })), "38k used");
  assert.equal(describeQuota(meter([])), "no limit reported");
});
