/** An endpoint's rows, its page and the notices of the watch
 * (src/shell2/pages/endpoint.ts; next-shell parity wave 2026-12-24, audit
 * rows IC-01, IC-02, IC-03). Before the wave an endpoint was one row with
 * the companion's label, Enter did nothing and nothing told of a change. */

import { describe, expect, it } from "bun:test";
import {
  ENDPOINT_PARTIAL,
  START_ENDPOINT_ID,
  endpointDetailLines,
  endpointFacts,
  endpointGoneLines,
  endpointItems,
  endpointNotices,
  endpointState,
  expiryText,
  isPending,
  leftText,
  spanText,
  startEndpointItem,
} from "../../src/shell2/pages/endpoint";
import type { DocLine } from "../../src/shell2/pages/types";

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const at = (ms: number): string => new Date(NOW + ms).toISOString();
const texts = (lines: readonly DocLine[]): string[] => lines.map((line) => line.map((one) => one.text).join("").trimEnd());

const REPLY = {
  endpoints: [
    { id: "ep-1", label: "ep-1  ready  model=fx-m,fx-n backend=vllm fx-node:8000", status: "ready" },
    { id: "ep-2", label: "plain words", status: "provisioning" },
    { id: "ep-1", label: "twice", status: "ready" },
    { id: "", label: "no id" },
    "not a row",
  ],
};
const STATE = {
  active_endpoints: [
    { instance_id: "ep-1", tier: "shared", owner_type: "project", url: "http://fx-node:8000/v1", source_name: "fx-gateway", created_at: at(-300_000), ready_at: at(-258_000), expires_at: at(47 * 60_000) },
  ],
};

describe("endpointFacts", () => {
  it("the companion's label gives model, backend and address; the snapshot's active endpoint the rest", () => {
    expect(endpointFacts(REPLY, STATE)).toEqual([
      {
        id: "ep-1",
        status: "ready",
        model: "fx-m,fx-n",
        backend: "vllm",
        address: "fx-node:8000",
        tier: "shared",
        owner: "project",
        url: "http://fx-node:8000/v1",
        source: "fx-gateway",
        createdAt: at(-300_000),
        readyAt: at(-258_000),
        expiresAt: at(47 * 60_000),
      },
      { id: "ep-2", status: "provisioning", model: "", backend: "", address: "", tier: "", owner: "", url: "", source: "", createdAt: "", readyAt: "", expiresAt: "" },
    ]);
  });

  it("wrong shapes give no endpoint", () => {
    for (const bad of [undefined, null, [], "x", { endpoints: "x" }, { endpoints: [1, null] }]) expect(endpointFacts(bad, bad)).toEqual([]);
  });
});

describe("the row", () => {
  it("status and what is left on the right, the tier first in the detail; Enter opens it, `.` stops it", () => {
    expect(endpointItems(REPLY, NOW, STATE)).toEqual([
      { id: "endpoints:ep-1", group: "endpoints", title: "fx-m,fx-n", state: "done", detail: "shared · ep-1 · fx-node:8000 (vllm)", right: "ready · 47 m left", actions: ["stop"] },
      { id: "endpoints:ep-2", group: "endpoints", title: "ep-2", state: "running", detail: "", right: "provisioning", actions: ["stop"] },
    ]);
  });

  it("the row that starts an endpoint is not counted with them", () => {
    expect(startEndpointItem()).toEqual({ id: START_ENDPOINT_ID, group: "endpoints", title: "start endpoint", detail: "pick a model to serve", right: "", extra: true });
  });

  it("states and spans", () => {
    expect(["ready", "Running", "provisioning", "failed", "expired", "odd"].map(endpointState)).toEqual(["done", "done", "running", "failed", "stopped", "waiting"]);
    expect([isPending("starting"), isPending("ready")]).toEqual([true, false]);
    expect([spanText(47 * 60_000), spanText(3 * 3_600_000 + 12 * 60_000), spanText(2 * 86_400_000 + 4 * 3_600_000)]).toEqual(["47 m", "3 h 12 m", "2 d 4 h"]);
    expect([expiryText("", NOW), expiryText(at(-1), NOW), expiryText(at(60 * 60_000), NOW)]).toEqual(["", "expired", "expires in 1 h"]);
    expect([leftText("", NOW), leftText(at(-1), NOW), leftText(at(60 * 60_000), NOW)]).toEqual(["", "expired", "1 h left"]);
  });
});

describe("the endpoint's page (IC-01)", () => {
  it("served model, address and backend, tier and owner, url, source, cold start, the three times", () => {
    const [first] = endpointFacts(REPLY, STATE);
    expect(texts(endpointDetailLines(first!, NOW, 0))).toEqual([
      " Endpoint ep-1",
      "   served model    fx-m,fx-n",
      "   status          ready",
      "   address         fx-node:8000 (vllm)",
      "   tier            shared · owner project",
      "   url             http://fx-node:8000/v1",
      "   source          fx-gateway",
      "   cold start      42 s",
      "   created         Dec 24 11:55",
      "   ready           Dec 24 11:55",
      "   expires         Dec 24 12:47 (in 47 m)",
    ]);
  });

  it("without the snapshot's row it says what is missing and why, never an empty label", () => {
    const [first] = endpointFacts(REPLY);
    expect(texts(endpointDetailLines(first!, NOW, 0))).toEqual([" Endpoint ep-1", "   served model    fx-m,fx-n", "   status          ready", "   address         fx-node:8000 (vllm)", "", `   ${ENDPOINT_PARTIAL}`]);
  });

  it("an endpoint that went away", () => {
    expect(texts(endpointGoneLines("ep-9"))).toEqual([" Endpoint ep-9", "   this endpoint is no longer listed (stopped or expired)"]);
  });
});

describe("the watch's notices (IC-02)", () => {
  const before = endpointFacts({ endpoints: [{ id: "a", status: "provisioning", label: "a  provisioning  model=fx-m backend=b h:1" }, { id: "b", status: "ready" }, { id: "c", status: "ready" }] });
  const after = endpointFacts({ endpoints: [{ id: "a", status: "ready", label: "a  ready  model=fx-m backend=b h:1" }, { id: "b", status: "failed" }, { id: "d", status: "provisioning" }] });

  it("ready, failed, created, removed; one line each", () => {
    expect(endpointNotices(before, after)).toEqual(["endpoint ready: fx-m (a)", "endpoint failed: b · failed", "endpoint created: d · provisioning", "endpoint removed: c"]);
  });

  it("the first read and an unchanged list say nothing", () => {
    expect(endpointNotices(undefined, after)).toEqual([]);
    expect(endpointNotices(after, after)).toEqual([]);
  });
});
