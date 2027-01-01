import { describe, expect, test } from "bun:test";
import { RemoteWatch } from "../../src/shell2/state/remote-watch";

describe("remote watch latency", () => {
  test("each new turn syncs immediately, not one poll later", async () => {
    let turnOpen = true;
    const methods: string[] = [];
    const watch = new RemoteWatch({
      live: () => true,
      turnOpen: () => turnOpen,
      phase: () => "running",
      request: async (method) => {
        methods.push(method);
        turnOpen = false;
      },
    }, { turnMs: 1_000, idleMs: 1_000 });

    watch.arm();
    await Bun.sleep(5);
    expect(methods).toEqual(["session.venue_sync"]);

    turnOpen = true;
    watch.arm();
    await Bun.sleep(5);
    expect(methods).toEqual(["session.venue_sync", "session.venue_sync"]);
    watch.stop();
  });
});
