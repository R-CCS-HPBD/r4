// @ts-expect-error -- Bun supplies this runtime-only module; r4-web has no Bun types.
import { beforeEach, describe, expect, it, mock } from "bun:test";

type GatewayHandler = (path: string, init?: RequestInit) => Promise<Response>;

let handler: GatewayHandler = async () => {
  throw new Error("gateway handler was not configured");
};
const gatewayFetchMock = mock((path: string, init?: RequestInit) => handler(path, init));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const {
  buildMediaSelectionRefs,
  listMediaTree,
  listMediaTreeRecursive,
  lookupUploads,
  uploadDurableFile,
} = await import("./mediaTree");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function capturePages(pages: unknown[]): string[] {
  const requests: string[] = [];
  handler = async (path) => {
    requests.push(path);
    const page = pages.shift();
    if (page === undefined) {
      throw new Error("unexpected extra gateway request");
    }
    return jsonResponse(page);
  };
  return requests;
}

function query(path: string): URLSearchParams {
  return new URLSearchParams(path.slice(path.indexOf("?") + 1));
}

function makeUploadEntries(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    path: `file-${index}.dat`,
    size: index + 1,
    sha256: "a".repeat(64),
  }));
}

function captureLevels(levels: Record<string, unknown[]>): string[] {
  const requests: string[] = [];
  handler = async (path) => {
    requests.push(path);
    const prefix = query(path).get("prefix") ?? "";
    const page = levels[prefix]?.shift();
    if (page === undefined) {
      throw new Error(`unexpected gateway request for prefix ${prefix}`);
    }
    return jsonResponse(page);
  };
  return requests;
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
});

describe("buildMediaSelectionRefs", () => {
  it("returns an empty list for an empty selection", () => {
    expect(buildMediaSelectionRefs([])).toEqual([]);
  });

  it("preserves full keys across multiple directories", () => {
    expect(buildMediaSelectionRefs([
      { bucket: "project-output", key: "runs/alpha/clip.mp4", is_dir: false },
      { bucket: "project-output", key: "runs/beta/nested/clip.mov", is_dir: false },
    ])).toEqual([
      "s3://project-output/runs/alpha/clip.mp4",
      "s3://project-output/runs/beta/nested/clip.mov",
    ]);
  });

  it("keeps duplicate basenames distinct across directories and buckets", () => {
    expect(buildMediaSelectionRefs([
      { bucket: "project-a", key: "camera-a/clip.mp4", is_dir: false },
      { bucket: "project-a", key: "camera-b/clip.mp4", is_dir: false },
      { bucket: "project-b", key: "camera-a/clip.mp4", is_dir: false },
    ])).toEqual([
      "s3://project-a/camera-a/clip.mp4",
      "s3://project-a/camera-b/clip.mp4",
      "s3://project-b/camera-a/clip.mp4",
    ]);
  });

  it("omits directory entries without collapsing file keys", () => {
    expect(buildMediaSelectionRefs([
      { bucket: "project-output", key: "runs/", is_dir: true },
      { bucket: "project-output", key: "runs/alpha/clip.mp4", is_dir: false },
      { bucket: "project-output", key: "runs/alpha/", is_dir: true },
    ])).toEqual(["s3://project-output/runs/alpha/clip.mp4"]);
  });
});

describe("listMediaTree", () => {
  it("constructs a one-level query without provenance by default", async () => {
    const requests = capturePages([{ prefixes: ["runs/"], objects: [] }]);

    await expect(listMediaTree("project-output", "runs/")).resolves.toEqual({
      prefixes: ["runs/"],
      objects: [],
    });

    expect(requests).toHaveLength(1);
    const params = query(requests[0]!);
    expect(params.get("bucket")).toBe("project-output");
    expect(params.get("prefix")).toBe("runs/");
    expect(params.get("delimiter")).toBe("/");
    expect(params.has("fields")).toBe(false);
    expect(params.has("token")).toBe(false);
  });

  it("requests provenance only when explicitly enabled", async () => {
    const requests = capturePages([{ prefixes: [], objects: [] }]);

    await listMediaTree("project-output", "", { provenance: true });

    expect(query(requests[0]!).get("fields")).toBe("provenance");
    expect(query(requests[0]!).get("delimiter")).toBe("/");
  });

  it("follows all pages and preserves raw keys, prefixes, and provenance", async () => {
    const firstObject = {
      key: "runs/root file.txt?version=1#raw",
      size: 12,
      etag: "etag-1",
      provenance: { sha256_state: "verified", source_ref: { execution_id: "run-1" } },
    };
    const secondObject = {
      key: "runs/child/nested.bin",
      size: 3,
      provenance: null,
    };
    const requests = capturePages([
      {
        prefixes: ["runs/a/"],
        objects: [firstObject],
        next_token: "next /+?=&",
      },
      {
        prefixes: ["runs/b/"],
        objects: [secondObject],
        next_token: null,
      },
    ]);

    const result = await listMediaTree("project-output", "runs/", true);

    expect(result).toEqual({
      prefixes: ["runs/a/", "runs/b/"],
      objects: [firstObject, secondObject],
    });
    expect(requests).toHaveLength(2);
    expect(query(requests[0]!).get("prefix")).toBe("runs/");
    expect(query(requests[1]!).get("prefix")).toBe("runs/");
    expect(query(requests[1]!).get("token")).toBe("next /+?=&");
    expect(query(requests[1]!).get("fields")).toBe("provenance");
  });

  it("one-level tree rejects a repeated continuation token", async () => {
    const requests = capturePages([
      { prefixes: [], objects: [], next_token: "repeat-token" },
      { prefixes: [], objects: [], next_token: "repeat-token" },
    ]);

    await expect(listMediaTree("project-output", "runs/")).rejects.toThrow(
      "malformed file listing: repeated continuation token",
    );
    expect(requests).toHaveLength(2);
  });

  it("rejects malformed listing entries with their field and index", async () => {
    const cases: Array<[unknown, string]> = [
      [{ prefixes: [7], objects: [] }, "prefixes[0] must be a string"],
      [{ prefixes: [], objects: ["not-an-object"] }, "objects[0] must be an object"],
      [
        { prefixes: [], objects: [{ key: "runs/x", provenance: [] }] },
        "objects[0].provenance must be an object or null",
      ],
      [{ prefixes: {}, objects: [] }, "prefixes must be an array"],
      [null, "level must be an object"],
    ];

    for (const [page, message] of cases) {
      capturePages([page]);
      await expect(listMediaTree("project-output")).rejects.toThrow(message);
    }
  });

  it("reports invalid JSON and HTTP failures usefully", async () => {
    handler = async () => new Response("not-json", { status: 200 });
    await expect(listMediaTree("project-output")).rejects.toThrow(
      "malformed file listing: response must be valid JSON",
    );

    handler = async () => new Response("denied", { status: 403 });
    await expect(listMediaTree("project-output")).rejects.toThrow(
      "file listing request failed: HTTP 403",
    );
  });
});

describe("listMediaTreeRecursive", () => {
  it("confines recursive traversal to the requested subtree", async () => {
    const requests: string[] = [];
    handler = async (path) => {
      requests.push(path);
      return jsonResponse({
        prefixes: path.includes("prefix=runs2%2F") ? [] : ["runs2/"],
        objects: [],
      });
    };

    await expect(listMediaTreeRecursive("project-output", "runs/")).rejects.toThrow(
      "malformed file listing: child prefix outside requested subtree",
    );
    expect(requests).toEqual([
      "/gw/files/list?bucket=project-output&prefix=runs%2F&delimiter=%2F",
    ]);
  });

  it("walks nested pages and retains raw keys, directories, and provenance", async () => {
    const rootObject = {
      key: "runs/root file.txt?version=1#raw",
      size: 12,
      provenance: { sha256_state: "verified", source_ref: { execution_id: "run-1" } },
    };
    const childObject = {
      key: "runs/alpha/child.bin",
      size: 4,
      provenance: null,
    };
    const nestedObject = {
      key: "runs/alpha/nested/deep.raw",
      size: 8,
      etag: "etag-deep",
      provenance: { source_kind: "step_output", step: "detect" },
    };
    const requests = captureLevels({
      "runs/": [
        {
          prefixes: ["runs/alpha/", "runs/empty/"],
          objects: [rootObject],
          next_token: null,
        },
      ],
      "runs/alpha/": [
        {
          prefixes: ["runs/alpha/nested/"],
          objects: [childObject],
          next_token: "alpha /+?=&",
        },
        { prefixes: [], objects: [], next_token: null },
      ],
      "runs/alpha/nested/": [
        { prefixes: [], objects: [nestedObject], next_token: null },
      ],
      "runs/empty/": [{ prefixes: [], objects: [], next_token: null }],
    });

    const result = await listMediaTreeRecursive("project-output", "runs/", {
      provenance: true,
    });

    expect(result).toEqual([
      { ...rootObject, bucket: "project-output", is_dir: false },
      { bucket: "project-output", key: "runs/alpha/", is_dir: true },
      { ...childObject, bucket: "project-output", is_dir: false },
      { bucket: "project-output", key: "runs/alpha/nested/", is_dir: true },
      { ...nestedObject, bucket: "project-output", is_dir: false },
      { bucket: "project-output", key: "runs/empty/", is_dir: true },
    ]);
    expect(requests.map((path) => query(path).get("prefix"))).toEqual([
      "runs/",
      "runs/alpha/",
      "runs/alpha/",
      "runs/alpha/nested/",
      "runs/empty/",
    ]);
    expect(requests.map((path) => query(path).get("token"))).toEqual([
      null,
      null,
      "alpha /+?=&",
      null,
      null,
    ]);
    for (const path of requests) {
      expect(query(path).get("delimiter")).toBe("/");
      expect(query(path).get("fields")).toBe("provenance");
    }
  });

  it("does not fetch or emit a repeated prefix more than once", async () => {
    const requests = captureLevels({
      "runs/": [
        {
          prefixes: ["runs/a/", "runs/a/"],
          objects: [{ key: "runs/root.txt" }],
          next_token: null,
        },
      ],
      "runs/a/": [
        {
          prefixes: ["runs/", "runs/a/", "runs/a/nested/", "runs/a/nested/"],
          objects: [],
          next_token: null,
        },
      ],
      "runs/a/nested/": [{ prefixes: [], objects: [], next_token: null }],
    });

    const result = await listMediaTreeRecursive("project-output", "runs/");

    expect(requests.map((path) => query(path).get("prefix"))).toEqual([
      "runs/",
      "runs/a/",
      "runs/a/nested/",
    ]);
    expect(result).toEqual([
      { bucket: "project-output", key: "runs/root.txt", is_dir: false },
      { bucket: "project-output", key: "runs/a/", is_dir: true },
      { bucket: "project-output", key: "runs/a/nested/", is_dir: true },
    ]);
  });

  it("returns an empty list for an empty subtree", async () => {
    const requests = capturePages([{ prefixes: [], objects: [], next_token: null }]);

    await expect(listMediaTreeRecursive("project-output", "empty/")).resolves.toEqual([]);

    expect(requests).toHaveLength(1);
    expect(query(requests[0]!).get("prefix")).toBe("empty/");
  });

  it("forwards an abort signal through recursive tree pages", async () => {
    const controller = new AbortController();
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const pages: Record<string, unknown[]> = {
      "runs/": [
        { prefixes: ["runs/alpha/"], objects: [], next_token: "root-next" },
        { prefixes: [], objects: [], next_token: null },
      ],
      "runs/alpha/": [
        { prefixes: [], objects: [], next_token: "child-next" },
        { prefixes: [], objects: [], next_token: null },
      ],
    };
    handler = async (path, init) => {
      requests.push({ path, init });
      const prefix = query(path).get("prefix") ?? "";
      const page = pages[prefix]?.shift();
      if (page === undefined) {
        throw new Error(`unexpected gateway request for prefix ${prefix}`);
      }
      return jsonResponse(page);
    };

    await listMediaTreeRecursive("project-output", "runs/", {
      signal: controller.signal,
    });

    expect(requests.map(({ path }) => query(path).get("prefix"))).toEqual([
      "runs/",
      "runs/",
      "runs/alpha/",
      "runs/alpha/",
    ]);
    for (const request of requests) {
      expect(request.init?.signal).toBe(controller.signal);
    }
  });
});

describe("lookupUploads", () => {
  it("posts the local inventory using the gateway lookup contract", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      return jsonResponse({ items: [] });
    };
    const entries = [
      { path: "images/a.raw", size: 3, sha256: "a".repeat(64) },
      { path: "nested/b.txt", size: 12, sha256: "b".repeat(64) },
    ];

    await expect(
      lookupUploads("alice.lab.inputs", entries, { rootLabel: "inputs" }),
    ).resolves.toEqual([]);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.path).toBe("/gw/uploads/lookup");
    expect(requests[0]!.init?.method).toBe("POST");
    expect(requests[0]!.init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      bucket: "alice.lab.inputs",
      root_label: "inputs",
      batch_id: null,
      items: [
        { rel_path: "images/a.raw", size: 3, sha256: "a".repeat(64) },
        { rel_path: "nested/b.txt", size: 12, sha256: "b".repeat(64) },
      ],
    });
  });

  it("keeps a blank batch ID as an all-batches lookup", async () => {
    const bodies: Array<{ batch_id: string | null }> = [];
    handler = async (_path, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({ items: [] });
    };

    await lookupUploads("alice.lab.inputs", [
      { path: "a.txt", size: 1, sha256: "a".repeat(64) },
    ], { batchId: "  \t  " });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.batch_id).toBeNull();
  });

  it("preserves every upload state and optional server metadata", async () => {
    const items = [
      { rel_path: "missing.dat", state: "absent" },
      {
        rel_path: "pending.dat",
        state: "in_progress",
        upload_id: "upload-1",
        received_bytes: 2,
      },
      {
        rel_path: "same.dat",
        state: "present_verified",
        size: 3,
        sha256: "c".repeat(64),
        etag: "etag-1",
      },
      {
        rel_path: "changed.dat",
        state: "present_changed",
        size: 4,
        sha256: "d".repeat(64),
        reason: "sha256_mismatch",
      },
    ];
    handler = async () => jsonResponse({ items });

    await expect(lookupUploads("alice.lab.inputs", [
      { path: "missing.dat", size: 3, sha256: "a".repeat(64) },
    ], "inputs")).resolves.toEqual(items);
  });

  it("returns an empty result without a gateway request", async () => {
    await expect(lookupUploads("alice.lab.inputs", [])).resolves.toEqual([]);
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  it("splits inventories into sequential 1000-item requests and preserves order", async () => {
    const entries = makeUploadEntries(2001);
    const requests: Array<{
      root_label: string;
      batch_id: null;
      items: Array<{ rel_path: string }>;
    }> = [];
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    handler = async (_path, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      if (requests.length === 1) {
        await firstRequest;
      }
      return jsonResponse({
        items: body.items.map((item: { rel_path: string }) => ({
          rel_path: item.rel_path,
          state: "absent",
        })),
      });
    };

    const pending = lookupUploads("alice.lab.inputs", entries, { rootLabel: "inputs" });
    await Promise.resolve();
    expect(requests.map((request) => request.items.length)).toEqual([1000]);
    releaseFirst();
    const results = await pending;

    expect(requests.map((request) => request.items.length)).toEqual([1000, 1000, 1]);
    expect(requests.flatMap((request) => request.items.map((item) => item.rel_path)))
      .toEqual(entries.map((entry) => entry.path));
    expect(results.map((result) => result.rel_path)).toEqual(entries.map((entry) => entry.path));
    expect(requests.every((request) => request.root_label === "inputs" && request.batch_id === null))
      .toBe(true);
  });

  it("sends the trimmed batch ID on every lookup page", async () => {
    const entries = makeUploadEntries(1001);
    const batchIds: Array<string | null> = [];
    handler = async (_path, init) => {
      const body = JSON.parse(String(init?.body));
      batchIds.push(body.batch_id);
      return jsonResponse({ items: [] });
    };

    await lookupUploads("alice.lab.inputs", entries, {
      rootLabel: "inputs",
      batchId: "  batch-42  ",
    });

    expect(batchIds).toEqual(["batch-42", "batch-42"]);
  });

  it("stops at a failing chunk and propagates its error", async () => {
    const entries = makeUploadEntries(2001);
    const requestSizes: number[] = [];
    handler = async (_path, init) => {
      const body = JSON.parse(String(init?.body));
      requestSizes.push(body.items.length);
      if (requestSizes.length === 2) {
        return new Response("unavailable", { status: 503 });
      }
      return jsonResponse({
        items: body.items.map((item: { rel_path: string }) => ({
          rel_path: item.rel_path,
          state: "absent",
        })),
      });
    };

    await expect(lookupUploads("alice.lab.inputs", entries))
      .rejects.toThrow("upload lookup request failed: HTTP 503");
    expect(requestSizes).toEqual([1000, 1000]);
  });

  it("propagates HTTP failures", async () => {
    handler = async () => new Response("unavailable", { status: 503 });

    await expect(
      lookupUploads("alice.lab.inputs", [
        { path: "a.txt", size: 1, sha256: "a".repeat(64) },
      ]),
    ).rejects.toThrow("upload lookup request failed: HTTP 503");
  });
});

describe("uploadDurableFile", () => {
  const fileDigest = "72399361da6a7754fec986dca5b7cbaf1c810a28ded4abaf56b2106d06cb78b0";
  const entry = { path: "nested/a.txt", size: 10, sha256: fileDigest };

  it("uploads a file through the durable manifest protocol", async () => {
    const file = new File(["abcdefghij"], "a.txt", { lastModified: 1700000000000 });
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const manifests: Record<string, unknown>[] = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      if (path === "/gw/uploads/manifests") {
        return jsonResponse({
          status: "uploading",
          manifest: { manifest_id: "upload/one", part_size: 4 },
        });
      }
      if (path === "/gw/uploads/manifests/upload%2Fone") {
        return jsonResponse({ manifest: { received_parts: [2] } });
      }
      if (path.endsWith("/parts/1") || path.endsWith("/parts/3")) {
        return jsonResponse({ status: "received" });
      }
      if (path === "/gw/uploads/manifests/upload%2Fone/complete") {
        return jsonResponse({ status: "verified", manifest_id: "upload/one" });
      }
      throw new Error(`unexpected gateway request: ${path}`);
    };

    await expect(uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      partSize: 4,
      onManifest: (manifest) => manifests.push(manifest),
    })).resolves.toEqual({ status: "verified", manifest_id: "upload/one" });

    expect(manifests).toEqual([{ manifest_id: "upload/one", part_size: 4 }]);
    expect(requests.map(({ path }) => path)).toEqual([
      "/gw/uploads/manifests",
      "/gw/uploads/manifests/upload%2Fone",
      "/gw/uploads/manifests/upload%2Fone/parts/1",
      "/gw/uploads/manifests/upload%2Fone/parts/3",
      "/gw/uploads/manifests/upload%2Fone/complete",
    ]);
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      bucket: "alice.lab.inputs",
      key: "intake/local/inputs/nested/a.txt",
      size: 10,
      sha256_declared: fileDigest,
      client_relpath: "nested/a.txt",
      root_label: "inputs",
      client_mtime: 1700000000,
      batch_id: "batch-1",
    });
    expect(requests[0]!.init?.method).toBe("POST");
    expect(requests[2]!.init?.method).toBe("PUT");
    expect(requests[2]!.init?.headers).toEqual({
      "Content-Type": "application/octet-stream",
      "X-Part-SHA256": "88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589",
    });
    expect(requests[3]!.init?.headers).toEqual({
      "Content-Type": "application/octet-stream",
      "X-Part-SHA256": "c9df9c3f2963b19b9b95f58c4d33b053fa9f8586dd6ee04126e52a868f882108",
    });
    expect(await new Response(requests[2]!.init?.body).text()).toBe("abcd");
    expect(await new Response(requests[3]!.init?.body).text()).toBe("ij");
    expect(requests[4]!.init?.method).toBe("POST");
  });

  it("resumes from received parts without re-uploading acknowledged parts", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      if (path === "/gw/uploads/manifests/resume%2Fone") {
        return jsonResponse({ received_parts: [1, 3] });
      }
      if (path === "/gw/uploads/manifests/resume%2Fone/parts/2") {
        return jsonResponse({ status: "received" });
      }
      if (path === "/gw/uploads/manifests/resume%2Fone/complete") {
        return jsonResponse({ status: "verified" });
      }
      throw new Error(`unexpected gateway request: ${path}`);
    };

    await uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      partSize: 4,
      resumeManifest: {
        manifest_id: "resume/one",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        batch_id: "batch-1",
        part_size: 4,
      },
    });

    expect(requests.map(({ path }) => path)).toEqual([
      "/gw/uploads/manifests/resume%2Fone",
      "/gw/uploads/manifests/resume%2Fone/parts/2",
      "/gw/uploads/manifests/resume%2Fone/complete",
    ]);
    expect(requests[1]!.init?.headers).toEqual({
      "Content-Type": "application/octet-stream",
      "X-Part-SHA256": "e5e088a0b66163a0a26a5e053d2a4496dc16ab6e0e3dd1adf2d16aa84a078c9d",
    });
    expect(await new Response(requests[1]!.init?.body).text()).toBe("efgh");
  });

  describe("durable resume safeguards", () => {
    const entry = {
      path: "nested/a.txt",
      size: 10,
      sha256: "72399361da6a7754fec986dca5b7cbaf1c810a28ded4abaf56b2106d06cb78b0",
    };
    const resumeManifest = {
      manifest_id: "resume/verified",
      bucket: "alice.lab.inputs",
      key: "intake/local/inputs/nested/a.txt",
      size: 10,
      sha256_declared: entry.sha256,
      batch_id: "batch-1",
      part_size: 4,
    };

    it("reuses a verified resume manifest without any gateway requests", async () => {
      const file = new File(["0123456789"], "a.txt");
      const manifest = { ...resumeManifest, status: "verified" };
      const requests: Array<{ path: string; method: string }> = [];
      handler = async (path, init) => {
        requests.push({ path, method: init?.method ?? "GET" });
        return jsonResponse({ status: "received" });
      };

      const result = await uploadDurableFile("alice.lab.inputs", file, entry, {
        rootLabel: "inputs",
        batchId: "batch-1",
        partSize: 4,
        resumeManifest: manifest,
      });

      expect(requests).toEqual([]);
      expect(result.status).toBe("verified");
      expect(result.manifest_id).toBe("resume/verified");
      expect(result.manifest).toEqual(manifest);
    });

    it("reuses a verified durable status before uploading missing parts", async () => {
      const file = new File(["0123456789"], "a.txt");
      const verifiedManifest = {
        ...resumeManifest,
        status: "verified",
        received_parts: [1],
      };
      const requests: Array<{ path: string; method: string }> = [];
      handler = async (path, init) => {
        requests.push({ path, method: init?.method ?? "GET" });
        if (path === "/gw/uploads/manifests/resume%2Fverified" && init?.method === "GET") {
          return jsonResponse({ status: "ok", manifest: verifiedManifest });
        }
        return jsonResponse({ status: "received" });
      };

      const result = await uploadDurableFile("alice.lab.inputs", file, entry, {
        rootLabel: "inputs",
        batchId: "batch-1",
        partSize: 4,
        resumeManifest: { ...resumeManifest, status: "uploading" },
      });

      expect(requests).toEqual([{
        path: "/gw/uploads/manifests/resume%2Fverified",
        method: "GET",
      }]);
      expect(result.status).toBe("verified");
      expect(result.manifest_id).toBe("resume/verified");
      expect(result.manifest).toEqual(verifiedManifest);
    });
  });

  it("refuses an unbatched resume of a batched manifest", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    let requests = 0;
    handler = async () => {
      requests += 1;
      throw new Error("a batch-mismatched resume must not reach the gateway");
    };

    await expect(uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "  \t  ",
      resumeManifest: {
        manifest_id: "resume/batched",
        status: "verified",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        batch_id: "batch-1",
      },
    })).rejects.toThrow("resume manifest batch_id does not match the requested batch");
    expect(requests).toBe(0);
  });

  it("refuses a batched resume of an unbatched manifest", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    let requests = 0;
    handler = async () => {
      requests += 1;
      throw new Error("a batch-mismatched resume must not reach the gateway");
    };

    await expect(uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      resumeManifest: {
        manifest_id: "resume/unbatched",
        status: "verified",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
      },
    })).rejects.toThrow("resume manifest batch_id does not match the requested batch");
    expect(requests).toBe(0);
  });

  it("refuses a resume from another batch", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    let requests = 0;
    handler = async () => {
      requests += 1;
      throw new Error("a batch-mismatched resume must not reach the gateway");
    };

    await expect(uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      resumeManifest: {
        manifest_id: "resume/other-batch",
        status: "verified",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        batch_id: "batch-2",
      },
    })).rejects.toThrow("resume manifest batch_id does not match the requested batch");
    expect(requests).toBe(0);
  });

  it("reuses a verified resume from the matching batch", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    let requests = 0;
    handler = async () => {
      requests += 1;
      throw new Error("a verified matching-batch resume must not reach the gateway");
    };

    const result = await uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "  batch-1  ",
      resumeManifest: {
        manifest_id: "resume/matching-batch",
        status: "verified",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        batch_id: "batch-1",
      },
    });

    expect(result.status).toBe("verified");
    expect(result.manifest_id).toBe("resume/matching-batch");
    expect(requests).toBe(0);
  });

  it("resumes a legacy unbatched manifest with a blank requested batch", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    const requests: Array<{ path: string; method?: string }> = [];
    handler = async (path, init) => {
      requests.push({ path, method: init?.method });
      if (path === "/gw/uploads/manifests/resume%2Flegacy") {
        return jsonResponse({ manifest: { received_parts: [1, 2, 3] } });
      }
      if (path === "/gw/uploads/manifests/resume%2Flegacy/complete") {
        return jsonResponse({ status: "verified" });
      }
      throw new Error(`unexpected gateway request: ${path}`);
    };

    const result = await uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "  \t  ",
      partSize: 4,
      resumeManifest: {
        manifest_id: "resume/legacy",
        status: "uploading",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        part_size: 4,
      },
    });

    expect(result.status).toBe("verified");
    expect(requests).toEqual([
      { path: "/gw/uploads/manifests/resume%2Flegacy", method: "GET" },
      { path: "/gw/uploads/manifests/resume%2Flegacy/complete", method: "POST" },
    ]);
  });

  it("reports per-part upload progress", async () => {
    const file = new File(["abcdefghij"], "a.txt");
    const progress: Array<[number, number]> = [];
    handler = async (path) => {
      if (path === "/gw/uploads/manifests") {
        return jsonResponse({
          status: "uploading",
          manifest: {
            manifest_id: "fresh/progress",
            bucket: "alice.lab.inputs",
            key: "intake/local/inputs/nested/a.txt",
            size: 10,
            sha256_declared: fileDigest,
            batch_id: "batch-1",
            part_size: 4,
          },
        });
      }
      if (path === "/gw/uploads/manifests/fresh%2Fprogress") {
        return jsonResponse({ received_parts: [] });
      }
      if (path.startsWith("/gw/uploads/manifests/fresh%2Fprogress/parts/")) {
        return jsonResponse({ status: "received" });
      }
      if (path === "/gw/uploads/manifests/fresh%2Fprogress/complete") {
        return jsonResponse({ status: "verified" });
      }
      if (path === "/gw/uploads/manifests/resume%2Fprogress") {
        return jsonResponse({ received_parts: [1, 3] });
      }
      if (path === "/gw/uploads/manifests/resume%2Fprogress/parts/2") {
        return jsonResponse({ status: "received" });
      }
      if (path === "/gw/uploads/manifests/resume%2Fprogress/complete") {
        return jsonResponse({ status: "verified" });
      }
      throw new Error(`unexpected gateway request: ${path}`);
    };

    await uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      partSize: 4,
      onProgress: (uploadedBytes, totalBytes) => {
        progress.push([uploadedBytes, totalBytes]);
      },
    });
    expect(progress).toEqual([[0, 10], [4, 10], [8, 10], [10, 10]]);

    progress.length = 0;
    await uploadDurableFile("alice.lab.inputs", file, entry, {
      rootLabel: "inputs",
      batchId: "batch-1",
      partSize: 4,
      resumeManifest: {
        manifest_id: "resume/progress",
        bucket: "alice.lab.inputs",
        key: "intake/local/inputs/nested/a.txt",
        size: 10,
        sha256_declared: fileDigest,
        batch_id: "batch-1",
        part_size: 4,
      },
      onProgress: (uploadedBytes, totalBytes) => {
        progress.push([uploadedBytes, totalBytes]);
      },
    });
    expect(progress).toEqual([[6, 10], [10, 10]]);

    progress.length = 0;
    handler = async () => jsonResponse({ status: "already_present" });
    await uploadDurableFile("alice.lab.inputs", file, entry, {
      onProgress: (uploadedBytes, totalBytes) => {
        progress.push([uploadedBytes, totalBytes]);
      },
    });
    expect(progress).toEqual([]);
  });
});
