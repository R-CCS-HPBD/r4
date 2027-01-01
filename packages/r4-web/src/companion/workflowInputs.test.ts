// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import { defaultText, fillInputTemplate, workflowInputFields } from "./workflowInputs";

const schema = {
  type: "object",
  required: ["bucket"],
  properties: {
    bucket: { type: "string", description: "Bucket the run writes to" },
    marker: { type: "string", default: "fixture" },
    threshold: { type: ["number", "null"] },
    labels: { type: "array" },
    odd: "not a schema",
  },
};

describe("inputs a workflow declares", () => {
  test("lists name, type, whether it is required, description and default", () => {
    expect(workflowInputFields(schema)).toEqual([
      { name: "bucket", type: "string", required: true, description: "Bucket the run writes to" },
      { name: "marker", type: "string", required: false, description: "", default: "fixture" },
      { name: "threshold", type: "number or null", required: false, description: "" },
      { name: "labels", type: "array", required: false, description: "" },
      { name: "odd", type: "", required: false, description: "" },
    ]);
    expect(defaultText(workflowInputFields(schema)[1]!)).toBe('"fixture"');
    expect(defaultText(workflowInputFields(schema)[0]!)).toBe("");
  });

  test("a schema without properties declares no inputs", () => {
    for (const none of [null, undefined, {}, { type: "object" }, { properties: [] }, "schema"]) {
      expect(workflowInputFields(none)).toEqual([]);
    }
  });

  test("the template adds every declared name and keeps what was typed", () => {
    const fields = workflowInputFields(schema);

    expect(JSON.parse(fillInputTemplate("{}", fields))).toEqual({
      bucket: "", marker: "fixture", threshold: 0, labels: [], odd: null,
    });
    expect(JSON.parse(fillInputTemplate('{"bucket":"mine","extra":1}', fields))).toEqual({
      bucket: "mine", marker: "fixture", threshold: 0, labels: [], odd: null, extra: 1,
    });
    expect(JSON.parse(fillInputTemplate("  ", fields))).toHaveProperty("bucket", "");
  });

  test("the template refuses text it would have to throw away", () => {
    const fields = workflowInputFields(schema);

    expect(() => fillInputTemplate('{"bucket":', fields)).toThrow("Fix the JSON in Input parameters first");
    expect(() => fillInputTemplate("[1]", fields)).toThrow("must be a JSON object");
  });
});
