/** `/health …` in the next shell (src/shell2/commands/routes.ts; parity wave
 * 2026-12-24, slash A18): every form but `authz` opens the status page.
 * On the old code `/health sources` fell through to the frozen dispatcher,
 * whose report reads a workspace the next shell never fills. */

import { describe, expect, it } from "bun:test";
import { resolveRoute } from "../../src/shell2/commands/routes";

describe("/health", () => {
  it("bare, or with any argument but authz, is the status page", () => {
    for (const line of ["/health", "/health sources", "/health  Gateway ", "/health all"]) expect(resolveRoute(line)).toEqual({ kind: "page", page: "status" });
  });

  it("`/health authz` stays with the classic command (its report is the dispatcher's)", () => {
    expect(resolveRoute("/health authz")).toBeNull();
    expect(resolveRoute("/health AUTHZ now")).toBeNull();
  });
});
