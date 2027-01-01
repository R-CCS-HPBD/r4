/** D-18/B4: producing step, partial state and storage on native output rows. */
import { describe, expect, test } from "bun:test";
import { wfResultsRows } from "../src/lib/mgmt-card-format";

const LONG_STEP = `prepare-${"x".repeat(180)}`;
const DIRECT = {
  schema_version: "1.0",
  execution_id: "exec-1",
  outputs: [
    {
      bucket: "out",
      key: "runs/1.csv",
      step: LONG_STEP,
      partial: false,
      storage: "run_record",
    },
    { bucket: "out", key: "runs/2.csv" },
  ],
};
const NESTED = { execution_id: "exec-1", result_manifest: DIRECT };

describe("native result-manifest output metadata", () => {
  for (const [kind, payload] of [["direct", DIRECT], ["nested", NESTED]] as const) {
    test(`${kind} manifest shows present state and omits absent state`, () => {
      const rows = wfResultsRows(payload);

      const firstOutput = rows.findIndex((row) => row.key === "output 1");
      const secondOutput = rows.findIndex((row) => row.key === "output 2");
      expect(rows.slice(firstOutput, secondOutput + 1)).toEqual([
        { key: "output 1", value: "out/runs/1.csv" },
        { key: "step", value: `${LONG_STEP.slice(0, 159)}…` },
        { key: "partial", value: "false" },
        { key: "storage", value: "run_record" },
        { key: "output 2", value: "out/runs/2.csv" },
      ]);
    });
  }
});
