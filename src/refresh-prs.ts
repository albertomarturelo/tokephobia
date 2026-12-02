#!/usr/bin/env node
// Detached background job: looks up each PR given as `owner/repo#N` with `gh`
// and writes its summary to the PR cache. Spawned by prs.ts; never runs on the
// rendering path. Only the state, draft flag and CI summary are kept.

import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { promisify } from "node:util";
import { readJson, writeJson } from "./cache.ts";
import { type PrCache, pickPr, prFile, prLock } from "./prs.ts";
import type { PrRef } from "./transcript.ts";

const run = promisify(execFile);

async function refresh(pr: PrRef): Promise<void> {
  const file = prFile(pr);
  let cache: PrCache;
  try {
    const { stdout } = await run(
      "gh",
      ["pr", "view", String(pr.number), "--repo", pr.repo, "--json", "state,isDraft,statusCheckRollup"],
      { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const picked = pickPr(JSON.parse(stdout), Date.now());
    if (!picked) throw new Error("unexpected answer");
    cache = picked;
  } catch {
    // No gh, not logged in, or no access: keep what was known and retry after one TTL.
    const prev = readJson<PrCache>(file);
    cache = { ...prev, checkedAt: Date.now(), error: true };
  }
  try {
    writeJson(file, cache);
  } finally {
    rmSync(prLock(pr), { force: true });
  }
}

const prs = process.argv.slice(2).flatMap((arg): PrRef[] => {
  const m = arg.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  return m ? [{ repo: m[1]!, number: Number(m[2]) }] : [];
});
await Promise.allSettled(prs.map(refresh));
