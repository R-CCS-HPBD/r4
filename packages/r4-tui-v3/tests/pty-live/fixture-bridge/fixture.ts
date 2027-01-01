/**
 * Offline fixture mode for the pty-live driver (plan H-9): a scratch home
 * plus `python` / `r4` shims, so the dev TUI boots in its normal CLI mode
 * with every subprocess answered locally.
 *
 *   python -m r4.companion.ui.bridge_server …  → bun fixture-bridge/server.ts
 *   python -c <code> [r4 args…], r4 [args…]    → canned CLI answers below
 *
 * The TUI pins its interpreter through R4_TUI_PYTHON (as `r4 console` does)
 * and probes a PATH `r4`; both point here. Nothing reads the user's config:
 * HOME, R4_CONFIG_HOME and the XDG roots all live in the scratch directory,
 * removed again by cleanup().
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FixtureHome {
  env: Record<string, string>;
  cleanup(): void;
}

/** One endpoint and one job for the Infrastructure pane journey. */
const ENDPOINTS = [{ instance_id: "fx-ep-1", model: "fx-endpoint-model", status: "ready", tier: "project" }];
const JOBS = [{ job_id: "fx-job-1", job_type: "fx-train-job", status: "running" }];

/** Two platform sources for `/source` (plan 2026-12-04, gap CN4): `.invalid`
 * addresses, so the health probe never reaches a host. */
const SOURCES = [
  { name: "rccs", kind: "platform", url: "https://gw.invalid/rccs", active: true, has_api_key: true },
  { name: "ai4s", kind: "platform", url: "https://gw.invalid/ai4s", active: false, has_api_key: true },
];

/** `r4 auth status` (text, as `_show_jwt_identity` prints it): signed in as
 * `probe-user`, or signed out with `R4_PTY_FIXTURE_AUTH=none`. */
const AUTH_STATUS = [
  `  "auth status")`,
  `    if [ "$R4_PTY_FIXTURE_AUTH" = "none" ]; then echo "No credentials for profile 'default' — r4 auth login" >&2; exit 1; fi`,
  `    printf '%s\\n' "OK Profile 'default' has credentials and Gateway accepts them" "    Username: probe-user" "    Expires in: 719h 12m"; exit 0 ;;`,
];

/** `R4_PTY_FIXTURE_INFRA_OK=1` (UX review 2026-12-30, classic lane): the
 * three Infrastructure-pane calls succeed, so a journey can see the outcome
 * of a confirmed stop / cancel and a job's details. Unset, they stay "not
 * scripted" (exit 1) as before. */
const INFRA_OK = [
  `  "endpoint down fx-ep-1") if [ -n "$R4_PTY_FIXTURE_INFRA_OK" ]; then echo "Stopped endpoint fx-ep-1"; exit 0; fi; echo "pty fixture: 'r4 $*' is not scripted" >&2; exit 1 ;;`,
  `  "job cancel fx-job-1") if [ -n "$R4_PTY_FIXTURE_INFRA_OK" ]; then echo "Cancelled job fx-job-1"; exit 0; fi; echo "pty fixture: 'r4 $*' is not scripted" >&2; exit 1 ;;`,
  `  "job describe fx-job-1") if [ -n "$R4_PTY_FIXTURE_INFRA_OK" ]; then printf '%s\\n' "job_id: fx-job-1" "job_type: fx-train-job" "status: running" "queue: fx-queue"; exit 0; fi; echo "pty fixture: 'r4 $*' is not scripted" >&2; exit 1 ;;`,
];

/** r4 CLI answers: `--version`, the infra listings, auth and sources (plan
 * 2026-12-04, lane L1), other JSON listings empty; the rest fail honestly.
 * Every call is appended to `$R4_PTY_FIXTURE_CLI_LOG` when it is set, so a
 * journey can assert the argv (never a key: login reads it on stdin, and
 * the shim drops stdin). */
const CLI_CASES = [
  `if [ -n "$R4_PTY_FIXTURE_CLI_LOG" ]; then echo "r4 $*" >> "$R4_PTY_FIXTURE_CLI_LOG"; fi`,
  `case "$*" in`,
  `  "") exit 0 ;;`,
  `  --version) echo "r4 0.0.0+pty-fixture"; exit 0 ;;`,
  ...AUTH_STATUS,
  `  "auth login --api-key-stdin") cat >/dev/null; echo "OK Saved API key to profile 'default'"; exit 0 ;;`,
  `  "auth logout") echo "OK Logged out of profile 'default'"; exit 0 ;;`,
  `  "source list --json --remote") echo '${JSON.stringify(SOURCES)}'; exit 0 ;;`,
  `  "source use "*) echo "OK Active source: $3"; exit 0 ;;`,
  `  "source add-ollama") echo "OK Added source 'ollama' (http://127.0.0.1:9/v1)"; exit 0 ;;`,
  `  "endpoint list --json --all") echo '${JSON.stringify(ENDPOINTS)}'; exit 0 ;;`,
  `  "job list --json --limit 20") echo '${JSON.stringify(JOBS)}'; exit 0 ;;`,
  ...INFRA_OK,
  `  *--json*) echo "[]"; exit 0 ;;`,
  `  *) echo "pty fixture: 'r4 $*' is not scripted" >&2; exit 1 ;;`,
  `esac`,
];

function writeShim(path: string, lines: string[]): void {
  writeFileSync(path, ["#!/usr/bin/env bash", ...lines, ""].join("\n"));
  chmodSync(path, 0o755);
}

export function createFixtureHome(bunBin: string): FixtureHome {
  const root = mkdtempSync(join(tmpdir(), "r4-pty-fixture-"));
  const bin = join(root, "bin");
  const home = join(root, "home");
  for (const dir of [bin, home, join(home, ".config", "r4")]) mkdirSync(dir, { recursive: true });
  const server = new URL("./server.ts", import.meta.url).pathname;
  writeShim(join(bin, "python"), [
    `if [ "$1" = "-m" ]; then exec "${bunBin}" "${server}"; fi`,
    `if [ "$1" = "-c" ]; then shift 2; fi`,
    ...CLI_CASES,
  ]);
  writeShim(join(bin, "r4"), CLI_CASES);
  const env: Record<string, string> = {
    R4_TUI_BACKEND: "cli",
    R4_TUI_PYTHON: join(bin, "python"),
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    HOME: home,
    R4_CONFIG_HOME: join(home, ".config", "r4"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    R4_TUI_WORKSPACE: home,
  };
  return {
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
