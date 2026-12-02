// State and CI of the pull requests a session opened or linked, from `gh`.
//
// Rendering never waits on `gh`: it reads a small per-PR cache and, for the
// ones that are stale, spawns a detached `refresh-prs.ts` that asks `gh` and
// writes the cache for the next render. Without `gh` (or its login) the PRs
// still show, just without their state.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cachePath, readJson, safeKey } from "./cache.ts";
import type { PrRef } from "./transcript.ts";

export type CiState = "pass" | "fail" | "pending" | "none";

export interface PrCache {
  /** Last attempt, successful or not: drives the refresh. */
  checkedAt: number;
  /** "OPEN" | "MERGED" | "CLOSED" from the last successful lookup. */
  state?: string;
  draft?: boolean;
  ci?: CiState;
  error?: boolean;
}

/** What the status line shows for one PR. */
export interface PrView {
  label: string;
  /** The PR's page, for Cmd/Ctrl+click. */
  url: string;
  /** Undefined when its state isn't known (no `gh`, not looked up yet). */
  ci?: CiState;
  draft?: boolean;
}

const OPEN_TTL_MS = 60_000;
const CLOSED_TTL_MS = 15 * 60_000;
const LOCK_TTL_MS = 30_000;

export const prKey = (pr: PrRef): string => safeKey(`${pr.repo}#${pr.number}`);
export const prFile = (pr: PrRef): string => cachePath("prs", `${prKey(pr)}.json`);
export const prLock = (pr: PrRef): string => cachePath("prs", `${prKey(pr)}.lock`);

const FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

/**
 * Folds `statusCheckRollup` (check runs and commit statuses) into one state:
 * any failure fails, otherwise anything unfinished is pending.
 */
export function summarizeChecks(rollup: unknown): CiState {
  if (!Array.isArray(rollup) || rollup.length === 0) return "none";
  let pending = false;
  for (const item of rollup) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const conclusion = typeof c.conclusion === "string" ? c.conclusion.toUpperCase() : "";
    const state = typeof c.state === "string" ? c.state.toUpperCase() : ""; // commit statuses
    if (FAILED.has(conclusion) || FAILED.has(state)) return "fail";
    if (typeof c.status === "string") {
      if (c.status.toUpperCase() !== "COMPLETED") pending = true; // check run
    } else if (state === "PENDING" || state === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "pass";
}

/** Keeps only the summary of `gh pr view --json state,isDraft,statusCheckRollup`. */
export function pickPr(data: unknown, now: number): PrCache | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  if (typeof d.state !== "string") return undefined;
  return { checkedAt: now, state: d.state.toUpperCase(), draft: d.isDraft === true, ci: summarizeChecks(d.statusCheckRollup) };
}

export function isPrStale(cache: PrCache | undefined, now: number): boolean {
  if (!cache || typeof cache.checkedAt !== "number") return true;
  const open = !cache.state || cache.state === "OPEN";
  return now - cache.checkedAt > (open ? OPEN_TTL_MS : CLOSED_TTL_MS);
}

/**
 * The session's PRs to show: open ones newest first, then drafts, then those
 * whose state isn't known yet; merged and closed ones are left out. Stale
 * entries are refreshed in the background.
 */
export function cachedPrs(prs: PrRef[], now = Date.now()): PrView[] {
  if (process.env.TOKEPHOBIA_NO_PRS || prs.length === 0) return [];
  const multiRepo = new Set(prs.map((p) => p.repo)).size > 1;
  const stale: PrRef[] = [];
  const rows: { view: PrView; rank: number; order: number }[] = [];

  prs.forEach((pr, order) => {
    const cache = readJson<PrCache>(prFile(pr));
    if (isPrStale(cache, now)) stale.push(pr);
    if (cache?.state === "MERGED" || cache?.state === "CLOSED") return;
    const label = `${multiRepo ? pr.repo.split("/")[1] : ""}#${pr.number}`;
    const known = cache?.state === "OPEN";
    const url = `https://github.com/${pr.repo}/pull/${pr.number}`;
    const view: PrView = known ? { label, url, ci: cache!.ci ?? "none", draft: cache!.draft } : { label, url };
    rows.push({ view, rank: !known ? 2 : view.draft ? 1 : 0, order });
  });

  if (stale.length) triggerRefresh(stale, now);
  return rows.sort((a, b) => a.rank - b.rank || b.order - a.order).map((r) => r.view);
}

function triggerRefresh(prs: PrRef[], now: number): void {
  try {
    mkdirSync(cachePath("prs"), { recursive: true });
    const todo = prs.filter((pr) => {
      const lock = prLock(pr);
      return !(existsSync(lock) && now - statSync(lock).mtimeMs < LOCK_TTL_MS);
    });
    if (!todo.length) return;
    for (const pr of todo) writeFileSync(prLock(pr), String(process.pid));
    const script = fileURLToPath(new URL("./refresh-prs.ts", import.meta.url));
    const args = todo.map((pr) => `${pr.repo}#${pr.number}`);
    spawn(process.execPath, [script, ...args], { detached: true, stdio: "ignore" }).unref();
  } catch {
    // No refresh this time; the locks expire on their own.
  }
}
