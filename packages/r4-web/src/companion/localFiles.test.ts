// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";

import { collectLocalFiles } from "./localFiles";
import { IncrementalSha256 } from "./sha256";

function selectedFile(selectionPath: string, contents: string): File {
  const name = selectionPath.split("/").pop() ?? selectionPath;
  const file = new File([contents], name);
  Object.defineProperty(file, "webkitRelativePath", { value: selectionPath });
  return file;
}

function digestChunks(chunks: string[]): string {
  const hash = new IncrementalSha256();
  const encoder = new TextEncoder();
  for (const chunk of chunks) hash.update(encoder.encode(chunk));
  return hash.digestHex();
}

describe("collectLocalFiles", () => {
  test("computes known SHA-256 vectors across incremental chunk boundaries", () => {
    expect(digestChunks([])).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(digestChunks(["a", "b", "c"])).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(digestChunks(["The quick brown fox ", "jumps over ", "the lazy dog"])).toBe(
      "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
    );
  });

  test("strips the selected root, sorts nested paths, and computes known digests", async () => {
    const files = [
      selectedFile("chosen-root/nested/beta.txt", "beta\n"),
      selectedFile("chosen-root/alpha.txt", "alpha\n"),
      selectedFile("chosen-root/nested/deeper/pi.txt", "pi: π\n"),
    ];

    const inventory = await collectLocalFiles(files);

    expect(inventory).toEqual([
      {
        path: "alpha.txt",
        size: 6,
        sha256: "b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060",
      },
      {
        path: "nested/beta.txt",
        size: 5,
        sha256: "f2c82decdd7181cf98945929a62598db7e6b477e11f6e0eb0ae97020eff151ad",
      },
      {
        path: "nested/deeper/pi.txt",
        size: 7,
        sha256: "577288be338728fd83f254407dbadcea3c7e02b2f182280509433e50e436c80a",
      },
    ]);
    for (const entry of inventory) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("returns the same inventory regardless of selection order", async () => {
    const files = [
      selectedFile("root/z-last.txt", "abc"),
      selectedFile("root/a-first.txt", ""),
      selectedFile("root/nested/middle.txt", "alpha\n"),
    ];

    const forward = await collectLocalFiles(files);
    const reversed = await collectLocalFiles([...files].reverse());

    expect(reversed).toEqual(forward);
    expect(forward.map(({ path }) => path)).toEqual([
      "a-first.txt",
      "nested/middle.txt",
      "z-last.txt",
    ]);
    expect(forward[0]).toEqual({
      path: "a-first.txt",
      size: 0,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    expect(forward[2]?.sha256).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("retains the relative structure of a single nested file", async () => {
    const inventory = await collectLocalFiles([
      selectedFile("root/one/two/only.txt", "abc"),
    ]);

    expect(inventory.map(({ path }) => path)).toEqual(["one/two/only.txt"]);
  });

  test("reads bounded slices and hashes a known vector across slice boundaries", async () => {
    const file = selectedFile("chosen-root/large.txt", "a".repeat(1_000_000));
    const originalSlice = file.slice.bind(file);
    const originalRead = file.arrayBuffer;
    const slices: Array<[number, number]> = [];
    Object.defineProperty(file, "arrayBuffer", {
      value: function (this: Blob) {
        expect(this).not.toBe(file);
        expect(this.size).toBeLessThanOrEqual(64 * 1024);
        return originalRead.call(this);
      },
    });
    Object.defineProperty(file, "slice", {
      value: (start: number, end: number) => {
        slices.push([start, end]);
        return originalSlice(start, end);
      },
    });

    await expect(collectLocalFiles([file])).resolves.toEqual([
      {
        path: "large.txt",
        size: 1_000_000,
        sha256: "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
      },
    ]);
    expect(slices.length).toBeGreaterThan(1);
    expect(slices.every(([start, end]) => end - start <= 64 * 1024)).toBe(true);
  });

  test("filters files and directories before reading bytes, independent of selection order", async () => {
    const excluded = selectedFile("chosen-root/unselected.txt", "do not read");
    let excludedReads = 0;
    Object.defineProperty(excluded, "arrayBuffer", {
      value: async () => {
        excludedReads += 1;
        throw new Error("an excluded file was read");
      },
    });
    Object.defineProperty(excluded, "slice", {
      value: () => {
        excludedReads += 1;
        throw new Error("an excluded file was read");
      },
    });
    const files = [
      selectedFile("chosen-root/nested/beta.txt", "beta\n"),
      excluded,
      selectedFile("chosen-root/alpha.txt", "alpha\n"),
      selectedFile("chosen-root/nested/deeper/pi.txt", "pi\n"),
    ];

    const inventory = await collectLocalFiles(files, ["nested", "alpha.txt"]);
    const reversed = await collectLocalFiles(
      [...files].reverse(),
      ["alpha.txt", "nested"],
    );

    expect(inventory.map(({ path }) => path)).toEqual([
      "alpha.txt",
      "nested/beta.txt",
      "nested/deeper/pi.txt",
    ]);
    expect(reversed).toEqual(inventory);
    expect(inventory[0]?.sha256).toBe(
      "b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060",
    );
    expect(excludedReads).toBe(0);
  });

  test("returns no entries and reads no bytes when selections match nothing", async () => {
    const file = selectedFile("chosen-root/alpha.txt", "alpha\n");
    let reads = 0;
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        reads += 1;
        return new ArrayBuffer(0);
      },
    });
    Object.defineProperty(file, "slice", {
      value: () => {
        reads += 1;
        throw new Error("an unselected file was read");
      },
    });

    await expect(collectLocalFiles([file], ["missing"])).resolves.toEqual([]);
    expect(reads).toBe(0);
  });

  test("rejects absolute paths and parent traversal before reading bytes", async () => {
    const file = selectedFile("chosen-root/alpha.txt", "alpha\n");
    let reads = 0;
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        reads += 1;
        return new ArrayBuffer(0);
      },
    });
    Object.defineProperty(file, "slice", {
      value: () => {
        reads += 1;
        throw new Error("an invalid selection read a file");
      },
    });

    for (const selection of ["/absolute.txt", "../outside.txt", "nested/../../outside.txt"]) {
      await expect(collectLocalFiles([file], [selection])).rejects.toThrow("selection");
    }
    expect(reads).toBe(0);
  });

  test("returns an empty inventory for an empty selection", async () => {
    await expect(collectLocalFiles([])).resolves.toEqual([]);
  });
});
