import assert from "node:assert/strict";
import test from "node:test";

import { attachLookupBadges } from "../../src/files/local-intake-lookup.ts";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);

function records() {
  return [
    {
      path: "missing.txt",
      name: "missing.txt",
      size: 1,
      type: "text/plain",
      lastModified: 100,
      sha256: DIGEST_A,
    },
    {
      path: "nested/verified.txt",
      name: "verified.txt",
      size: 4,
      type: "text/plain",
      lastModified: 200,
      sha256: DIGEST_B,
    },
    {
      path: "pending.csv",
      name: "pending.csv",
      size: 8,
      type: "text/csv",
      lastModified: 300,
      sha256: DIGEST_A,
    },
    {
      path: "changed.bin",
      name: "changed.bin",
      size: 16,
      type: "application/octet-stream",
      lastModified: 400,
      sha256: DIGEST_B,
    },
  ];
}

test("attaches verified lookup badges", () => {
  const inventory = records();
  const original = structuredClone(inventory);
  const response = {
    items: [
      { rel_path: "changed.bin", state: "present_changed" },
      { rel_path: "nested/verified.txt", state: "present_verified", size: 4, sha256: DIGEST_B },
      { rel_path: "pending.csv", state: "in_progress" },
      { rel_path: "missing.txt", state: "absent" },
    ],
  };

  const badged = attachLookupBadges(inventory, response);

  assert.deepEqual(badged, [
    { ...inventory[0], state: "absent" },
    { ...inventory[1], state: "present_verified" },
    { ...inventory[2], state: "in_progress" },
    { ...inventory[3], state: "present_changed" },
  ]);
  assert.deepEqual(inventory, original);
});

test("rejects verified rows with a mismatched path, size, or digest", () => {
  const inventory = records().slice(0, 2);
  const verified = { rel_path: "nested/verified.txt", state: "present_verified", size: 4, sha256: DIGEST_B };
  const absent = { rel_path: "missing.txt", state: "absent" };
  const mismatches = [
    [{ ...verified, rel_path: "other.txt" }, "unexpected path"],
    [{ ...verified, size: 5 }, "size mismatch"],
    [{ ...verified, sha256: DIGEST_A }, "sha256 mismatch"],
  ];

  for (const [row, message] of mismatches) {
    assert.throws(() => attachLookupBadges(inventory, { items: [absent, row] }), new RegExp(message));
  }
  assert.equal("state" in inventory[1], false);
});

test("rejects incomplete lookup responses without returning partial badges", () => {
  const inventory = records().slice(0, 2);
  const absent = { rel_path: "missing.txt", state: "absent" };
  const incompleteResponses = [
    null,
    {},
    { items: [] },
    { items: [absent] },
    { items: [absent, absent] },
  ];

  for (const response of incompleteResponses) {
    assert.throws(() => attachLookupBadges(inventory, response));
  }
  assert.deepEqual(inventory, records().slice(0, 2));
});
