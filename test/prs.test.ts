import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "tokephobia-prs-"));
process.env.TOKEPHOBIA_CACHE_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { writeJson } = await import("../src/cache.ts");
const { cachedPrs, isPrStale, pickPr, prFile, prLock, summarizeChecks } = await import("../src/prs.ts");

const NOW = Date.parse("2026-12-02T12:00:00Z");
const run = (status: string, conclusion = "") => ({ __typename: "CheckRun", name: "test", status, conclusion });
const ctx = (state: string) => ({ __typename: "StatusContext", context: "ci/x", state });

test("CI summary: any failure fails, else anything unfinished is pending", () => {
  assert.equal(summarizeChecks([]), "none");
  assert.equal(summarizeChecks(undefined), "none");
  assert.equal(summarizeChecks([run("COMPLETED", "SUCCESS"), run("COMPLETED", "SKIPPED")]), "pass");
  assert.equal(summarizeChecks([run("COMPLETED", "SUCCESS"), run("IN_PROGRESS")]), "pending");
  assert.equal(summarizeChecks([run("QUEUED"), run("COMPLETED", "TIMED_OUT")]), "fail");
  for (const c of ["FAILURE", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]) assert.equal(summarizeChecks([run("COMPLETED", c)]), "fail");
  assert.equal(summarizeChecks([ctx("SUCCESS"), ctx("PENDING")]), "pending");
  assert.equal(summarizeChecks([ctx("ERROR")]), "fail");
  assert.equal(summarizeChecks([ctx("SUCCESS"), run("COMPLETED", "NEUTRAL")]), "pass");
});

test("only the summary of gh's answer is kept", () => {
  const picked = pickPr({ state: "OPEN", isDraft: true, statusCheckRollup: [run("COMPLETED", "SUCCESS")], title: "x" }, NOW);
  assert.deepEqual(picked, { checkedAt: NOW, state: "OPEN", draft: true, ci: "pass" });
  assert.equal(pickPr({}, NOW), undefined);
  assert.equal(pickPr(null, NOW), undefined);
});

test("open PRs go stale after a minute, merged or closed ones after fifteen", () => {
  assert.equal(isPrStale(undefined, NOW), true);
  assert.equal(isPrStale({ checkedAt: NOW - 30_000, state: "OPEN" }, NOW), false);
  assert.equal(isPrStale({ checkedAt: NOW - 90_000, state: "OPEN" }, NOW), true);
  assert.equal(isPrStale({ checkedAt: NOW - 90_000, error: true }, NOW), true);
  assert.equal(isPrStale({ checkedAt: NOW - 10 * 60_000, state: "MERGED" }, NOW), false);
  assert.equal(isPrStale({ checkedAt: NOW - 20 * 60_000, state: "CLOSED" }, NOW), true);
});

test("open first, then drafts, then unknown; merged and closed drop off", () => {
  const pr = (number: number) => ({ repo: "o/r", number });
  writeJson(prFile(pr(1)), { checkedAt: NOW, state: "OPEN", draft: false, ci: "pass" });
  writeJson(prFile(pr(2)), { checkedAt: NOW, state: "MERGED", draft: false, ci: "pass" });
  writeJson(prFile(pr(3)), { checkedAt: NOW, state: "OPEN", draft: true, ci: "fail" });
  writeJson(prFile(pr(4)), { checkedAt: NOW, state: "OPEN", draft: false, ci: "pending" });
  writeJson(prFile(pr(5)), { checkedAt: NOW, state: "CLOSED" });
  // #6 has never been looked up: it's shown without a state.
  // Lock it so the test doesn't spawn a real refresh.
  writeJson(prLock(pr(6)), 1);

  assert.deepEqual(cachedPrs([1, 2, 3, 4, 5, 6].map(pr), NOW), [
    { label: "#4", url: "https://github.com/o/r/pull/4", ci: "pending", draft: false },
    { label: "#1", url: "https://github.com/o/r/pull/1", ci: "pass", draft: false },
    { label: "#3", url: "https://github.com/o/r/pull/3", ci: "fail", draft: true },
    { label: "#6", url: "https://github.com/o/r/pull/6" },
  ]);
});

test("PRs from several repos are labelled with the repo name", () => {
  const a = { repo: "o/web", number: 8 };
  const b = { repo: "o/api", number: 8 };
  for (const p of [a, b]) writeJson(prFile(p), { checkedAt: NOW, state: "OPEN", ci: "none" });
  assert.deepEqual(
    cachedPrs([a, b], NOW).map((v) => v.label),
    ["api#8", "web#8"],
  );
});

test("TOKEPHOBIA_NO_PRS turns the line off", () => {
  process.env.TOKEPHOBIA_NO_PRS = "1";
  try {
    assert.deepEqual(cachedPrs([{ repo: "o/r", number: 1 }], NOW), []);
  } finally {
    delete process.env.TOKEPHOBIA_NO_PRS;
  }
});
