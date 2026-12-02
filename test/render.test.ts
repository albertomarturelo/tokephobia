import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NO_COLOR = "1";
const { render } = await import("../src/render.ts");

test("model segment shows name, effort gauge and fast mode", () => {
  const out = render({ model: { name: "Opus 5.5", effort: "high", fast: true, thinking: true } });
  assert.match(out, /🤖 Opus 5\.5 · high ●●●○○ ⚡fast/);
  assert.doesNotMatch(out, /no thinking/);
});

test("unknown effort level shows the name without a gauge", () => {
  const out = render({ model: { name: "Fable 5.2", effort: "turbo" } });
  assert.match(out, /🤖 Fable 5\.2 · turbo\n/);
});

test("model without effort info shows just the name", () => {
  const out = render({ model: { name: "Opus 5.5", thinking: false } });
  assert.match(out, /🤖 Opus 5\.5 \(no thinking\)/);
});

test("plan usage: one calendar, 5h first, a model's week drops the reset it shares", () => {
  const now = Date.now();
  const week = now + 3 * 86_400_000;
  const out = render({
    limits: [
      { label: "5h", usedPct: 38, resetsAt: now + 2 * 3600_000 + 10_000 },
      { label: "week", usedPct: 56, resetsAt: week },
      { label: "Fable", usedPct: 91, resetsAt: week + 200 },
    ],
  });
  assert.match(out, /^\n?📅 5h 38% · reset in 2h   week 56% · reset \S+ \d\d:\d\d   Fable 91%\n$/u);
  assert.equal(out.match(/📅/g)?.length, 1);
});

const OSC8 = /\x1b\]8;;[^\x1b]*\x1b\\/g;

test("PR line: CI marks, drafts, unknown state dim, at most four then +N", () => {
  const out = render({
    prs: [
      { label: "#42", url: "https://github.com/o/r/pull/42", ci: "pending" },
      { label: "#38", url: "https://github.com/o/r/pull/38", ci: "pass" },
      { label: "#35", url: "https://github.com/o/r/pull/35", ci: "fail", draft: true },
      { label: "#30", url: "https://github.com/o/r/pull/30", ci: "none" },
      { label: "#12", url: "https://github.com/o/r/pull/12" },
      { label: "#11", url: "https://github.com/o/r/pull/11" },
    ],
  });
  assert.match(out.replace(OSC8, ""), /^🔀 #42 ⏳  #38 ✓  #35 ✗ draft  #30  \+2\n$/mu);
});

test("no PRs, no PR line", () => {
  assert.doesNotMatch(render({ prs: [] }), /🔀/u);
  assert.doesNotMatch(render({}), /🔀/u);
});

test("PR numbers link to their page, unless TOKEPHOBIA_NO_LINKS is set", () => {
  const url = "https://github.com/o/r/pull/42";
  const out = render({ prs: [{ label: "#42", url, ci: "pass" }] });
  assert.ok(out.includes(`\x1b]8;;${url}\x1b\\#42\x1b]8;;\x1b\\ ✓`));
  process.env.TOKEPHOBIA_NO_LINKS = "1";
  try {
    assert.equal(render({ prs: [{ label: "#42", url, ci: "pass" }] }), "\n🔀 #42 ✓\n");
  } finally {
    delete process.env.TOKEPHOBIA_NO_LINKS;
  }
});
