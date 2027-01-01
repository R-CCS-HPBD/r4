import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { WorkflowClientError } from "../../src/workflows/types";
import type { JsonRecord } from "../../src/workflows/types";
import { EXECUTION_ID, FakeTransport, PROJECT, PRINCIPAL, resultsBody } from "./fixtures";

const OUTPUT_BUCKET = "0195f4d4-8f6d-7b31-a9bd-dd9c9a1c2d44";
const SHA256 = "a".repeat(64);

function nativeManifest(outputs: unknown = nativeOutputs()): JsonRecord {
  return {
    schema_version: 1,
    execution_id: EXECUTION_ID,
    status: "succeeded",
    outputs,
  };
}

function nativeOutputs(): JsonRecord[] {
  return [
    {
      bucket: OUTPUT_BUCKET,
      key: `runs/${EXECUTION_ID}/segment/mask.png`,
      step: "segment",
      role: "final",
      partial: false,
      storage: "object_store",
      version: "version-7",
      etag: "etag-7",
      size_bytes: 4096,
      media_type: "image/png",
      checksum: { value: SHA256, state: "verified", algorithm: "sha256" },
      playback_candidates: [
        { bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/segment/mask.png`, kind: "image" },
      ],
    },
    {
      bucket: OUTPUT_BUCKET,
      key: `runs/${EXECUTION_ID}/prepare/config.json`,
      step: "prepare",
      role: null,
      partial: null,
      storage: null,
      version: null,
      etag: null,
      size_bytes: null,
      media_type: null,
      checksum: { value: SHA256, state: "pending" },
      playback_candidates: null,
    },
  ];
}

function clientWithManifest(manifest: JsonRecord): ReturnType<typeof createWorkflowClient> {
  const transport = new FakeTransport([
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, payload: manifest },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
  ]);
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

describe("native ADR-128 result manifest outputs", () => {
  it("keeps typed native identity, media, checksum and playback metadata through client.results", async () => {
    const manifest = nativeManifest();
    const results = await clientWithManifest(manifest).results(EXECUTION_ID);

    expect(results.manifest).toEqual(manifest);
    expect(results.nativeManifest?.raw).toEqual(manifest);
    expect(results.nativeManifest?.schemaVersion).toBe(1);
    expect(results.nativeManifest?.executionId).toBe(EXECUTION_ID);
    expect(results.nativeManifest?.outputs).toHaveLength(2);

    const [media, metadata] = results.nativeManifest?.outputs ?? [];
    expect(media).toMatchObject({
      step: "segment",
      bucket: OUTPUT_BUCKET,
      key: `runs/${EXECUTION_ID}/segment/mask.png`,
      role: "final",
      partial: false,
      storage: "object_store",
      version: "version-7",
      etag: "etag-7",
      sizeBytes: 4096,
      mediaType: "image/png",
      checksum: { value: SHA256, state: "verified", algorithm: "sha256" },
      playbackCandidates: [
        { bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/segment/mask.png`, kind: "image" },
      ],
    });
    expect(media?.raw).toEqual((manifest.outputs as JsonRecord[])[0]);
    expect(metadata).toMatchObject({
      step: "prepare",
      role: null,
      partial: null,
      storage: null,
      version: null,
      etag: null,
      sizeBytes: null,
      mediaType: null,
      checksum: { value: SHA256, state: "pending", algorithm: "sha256" },
      playbackCandidates: [],
    });
    expect(media).not.toHaveProperty("downloadUrl");
    expect(media).not.toHaveProperty("owner");
    expect(metadata?.checksum?.value).toBe(SHA256);
  });

  it("collects every native manifest page before returning results", async () => {
    const [firstOutput, secondOutput] = nativeOutputs();
    const firstPage = {
      ...nativeManifest([firstOutput]),
      next_cursor: "page-2",
      page_metadata: "first",
    };
    const secondPage = {
      ...nativeManifest([secondOutput]),
      next_cursor: null,
      page_metadata: "second",
    };
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, payload: firstPage },
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`,
        query: { cursor: "page-2" },
        payload: secondPage,
      },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
    ]);

    const results = await createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL })
      .results(EXECUTION_ID);

    expect(transport.calls[1]?.query).toEqual({ cursor: "page-2" });
    expect(results.nativeManifest?.outputs.map((output) => output.key)).toEqual([
      firstOutput.key,
      secondOutput.key,
    ]);
    expect(results.nativeManifest?.executionId).toBe(EXECUTION_ID);
    expect(results.nativeManifest?.schemaVersion).toBe(1);
    expect(results.nativeManifest?.nextCursor).toBeNull();
    expect(results.manifest).toEqual({
      ...firstPage,
      outputs: [firstOutput, secondOutput],
      next_cursor: null,
    });
    expect(results.nativeManifest?.raw).toEqual(results.manifest);
    expect(transport.remaining).toBe(0);
  });

  it("rejects a repeated native manifest cursor instead of looping", async () => {
    const [firstOutput, secondOutput] = nativeOutputs();
    const firstPage = { ...nativeManifest([firstOutput]), next_cursor: "stuck" };
    const secondPage = { ...nativeManifest([secondOutput]), next_cursor: "stuck" };
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, payload: firstPage },
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`,
        query: { cursor: "stuck" },
        payload: secondPage,
      },
    ]);

    const promise = createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL })
      .results(EXECUTION_ID);

    await expect(promise).rejects.toBeInstanceOf(WorkflowClientError);
    await expect(promise).rejects.toMatchObject({ code: "invalid_owner_response" });
    expect(transport.remaining).toBe(0);
  });

  it("keeps the legacy results fallback and both manifest views null on a native 404", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`,
        status: 404,
        code: "not_found",
      },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
    ]);
    const legacyClient = createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
    const results = await legacyClient.results(EXECUTION_ID);

    expect(results.manifest).toBeNull();
    expect(results.nativeManifest).toBeNull();
    expect(results.durableJobId).toBe(resultsBody().durable_job_id);
    expect(transport.remaining).toBe(0);
  });

  it("fails closed for malformed output collections and rows", async () => {
    const malformed = [
      null,
      {},
      [null],
      ["output"],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: 7 }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", size_bytes: -1 }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", size_bytes: 1.5 }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", media_type: 7 }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", partial: "false" }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", checksum: [] }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", checksum: { value: SHA256 } }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", checksum: { value: SHA256, state: "verified", algorithm: null } }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", playback_candidates: {} }],
      [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/ok.json`, step: "step", playback_candidates: [null] }],
    ];

    for (const outputs of malformed) {
      const promise = clientWithManifest(nativeManifest(outputs)).results(EXECUTION_ID);
      await expect(promise, JSON.stringify(outputs)).rejects.toBeInstanceOf(WorkflowClientError);
      await expect(promise).rejects.toMatchObject({ code: "invalid_owner_response" });
    }

    const unsafeKey = clientWithManifest(nativeManifest([
      { bucket: OUTPUT_BUCKET, key: "../outside.json", step: "step" },
    ])).results(EXECUTION_ID);
    await expect(unsafeKey).rejects.toBeInstanceOf(WorkflowClientError);
    await expect(unsafeKey).rejects.toMatchObject({ code: "download_policy_refused" });
  });

  it("retains execution binding and schema-version checks", async () => {
    for (const manifest of [
      { ...nativeManifest(), schema_version: 2 },
      { ...nativeManifest(), execution_id: "wf-other-execution" },
    ]) {
      const promise = clientWithManifest(manifest).results(EXECUTION_ID);
      await expect(promise).rejects.toBeInstanceOf(WorkflowClientError);
      await expect(promise).rejects.toMatchObject({ code: "invalid_owner_response" });
    }
  });
});
