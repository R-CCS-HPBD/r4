/**
 * Guard (2026-11-23): a `bun test` run never writes the user's real r4
 * config home through the Python side.
 *
 * About 45 test files start the real companion bridge. Its `initialize`
 * saves a fresh session, and the bridge resolves its files from
 * `$XDG_CONFIG_HOME/r4` (else `~/.config/r4`), never from the console's
 * R4_CONFIG_HOME: each run left ~33-66 empty sessions in the maintainer's
 * real ~/.config/r4/companion/sessions.db. tests/preload-config-home.ts now
 * hands every run a scratch XDG base and companion DB.
 *
 * The bridge case points the child's HOME at a sentinel dir: a bridge that
 * still fell back to `~/.config/r4` would create
 * <sentinel>/.config/r4/companion/sessions.db. Skips when the bridge's
 * Python cannot import r4 (a TUI-only checkout).
 */
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CompanionBridgeClient, probeBridgeImports, resolveBridgePython } from "../src/bridge/jsonl-client";

const sentinel = mkdtempSync(join(tmpdir(), "r4-sentinel-home-"));
// Another file's afterAll may have just removed its R4_TUI_PYTHON shim:
// a probe that cannot spawn counts as "no bridge here".
const bridgeReady = await probeBridgeImports(resolveBridgePython()).then(
  (probe) => probe.ok,
  () => false,
);

afterAll(() => {
  rmSync(sentinel, { recursive: true, force: true });
});

async function waitForAny(paths: string[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const seen = () => paths.some((p) => p && existsSync(p));
  while (!seen() && Date.now() < deadline) await Bun.sleep(100);
}

describe("bun test config home", () => {
  it("is one scratch XDG base that both the console and the bridge resolve", () => {
    const xdg = process.env.XDG_CONFIG_HOME ?? "";
    expect(xdg.startsWith(tmpdir())).toBe(true);
    expect(process.env.R4_TEST_DEFAULT_CONFIG_HOME).toBe(join(xdg, "r4"));
    // Python reads R4_CONFIG_HOME too (2026-11-23): an outer value must not survive.
    expect(process.env.R4_CONFIG_HOME).toBe(join(xdg, "r4"));
    expect(process.env.R4_COMPANION_DB).toBe(join(xdg, "r4", "companion", "sessions.db"));
  });

  it.skipIf(!bridgeReady)(
    "a real bridge's session lands in the scratch DB, nothing under HOME",
    async () => {
      const db = process.env.R4_COMPANION_DB ?? "";
      const leaked = join(sentinel, ".config", "r4", "companion", "sessions.db");
      const bridge = new CompanionBridgeClient({ envExtra: { HOME: sentinel } });
      try {
        await bridge.ensureStarted();
        await waitForAny([db, leaked], 15_000);
      } finally {
        await bridge.shutdown();
      }
      expect(readdirSync(sentinel)).toEqual([]);
      expect(dirname(db).startsWith(tmpdir())).toBe(true);
      expect(existsSync(db)).toBe(true);
    },
    60_000,
  );
});
