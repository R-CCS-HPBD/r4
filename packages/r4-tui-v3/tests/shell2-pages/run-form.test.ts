/** "Run workflow": the form and its parameters (task ux-s6a-05, src/shell2/pages/run-form.ts). */

import { describe, expect, it } from "bun:test";
import { coerceField, formFromDescribe, formParams } from "../../src/shell2/pages/run-form";
import type { RunField, RunForm } from "../../src/shell2/pages/types";


const DESCRIBE = {
  status: "ok",
  contract_version: "1",
  workflow_name: "fit-residuals",
  version: "1.2.0",
  versions: ["1.2.0", "1.1.0"],
  description: "fit a line\nto the picks",
  parameter_schema: {
    type: "object",
    properties: {
      input: { type: "string", description: "the picks file" },
      degree: { type: "integer", default: 1 },
      scale: { type: ["null", "number"], default: 0.5 },
      plot: { type: "boolean", default: true },
      stations: { type: "array", default: ["A", "B"] },
      options: { type: "object", default: { robust: true } },
      note: { description: "free text", default: "a\tb" },
      odd: "not a schema",
    },
    required: ["input", "degree", 7],
  },
  steps: [],
};

function field(over: Partial<RunField> = {}): RunField {
  return { name: "x", type: "string", required: false, description: "", value: "", ...over };
}

function form(over: Partial<RunForm> = {}): RunForm {
  return { workflow: "fit", version: "", description: "", fields: [], selected: 0, error: "", ...over };
}

describe("formFromDescribe", () => {
  it("one field per property, in order, with types, required and defaults as text", () => {
    expect(formFromDescribe(DESCRIBE, "asked", "")).toEqual({
      workflow: "fit-residuals",
      version: "1.2.0",
      description: "fit a line to the picks",
      fields: [
        { name: "input", type: "string", required: true, description: "the picks file", value: "" },
        { name: "degree", type: "integer", required: true, description: "", value: "1" },
        { name: "scale", type: "number", required: false, description: "", value: "0.5" },
        { name: "plot", type: "boolean", required: false, description: "", value: "true" },
        { name: "stations", type: "array", required: false, description: "", value: '["A","B"]' },
        { name: "options", type: "object", required: false, description: "", value: '{"robust":true}' },
        { name: "note", type: "string", required: false, description: "free text", value: "a\tb" },
        { name: "odd", type: "string", required: false, description: "", value: "" },
      ],
      selected: 0,
      error: "",
    });
  });

  it("the version asked for wins over the reply's", () => {
    expect(formFromDescribe(DESCRIBE, "asked", "1.1.0").version).toBe("1.1.0");
  });

  it("a reply of the wrong shape gives the asked name and no fields", () => {
    for (const reply of [undefined, null, "x", [], {}, { parameter_schema: "x" }, { parameter_schema: { properties: [] } }]) {
      expect(formFromDescribe(reply, "asked", "2")).toEqual({ workflow: "asked", version: "2", description: "", fields: [], selected: 0, error: "" });
    }
  });

  it("an unknown type is string; a null default is empty", () => {
    const reply = { parameter_schema: { properties: { a: { type: "file", default: null }, b: { type: ["null"] } } } };
    expect(formFromDescribe(reply, "w", "").fields.map((one) => [one.type, one.value])).toEqual([
      ["string", ""],
      ["string", ""],
    ]);
  });
});

describe("coerceField", () => {
  it("empty: required is an error, else left out", () => {
    expect(coerceField(field({ name: "input", required: true, value: "  " }))).toEqual({ ok: false, error: "input is required" });
    expect(coerceField(field({ value: "" }))).toEqual({ ok: true, value: undefined });
  });

  it("a string keeps its blanks", () => {
    expect(coerceField(field({ value: " a b " }))).toEqual({ ok: true, value: " a b " });
  });

  it("integers", () => {
    expect(coerceField(field({ type: "integer", value: " 42 " }))).toEqual({ ok: true, value: 42 });
    expect(coerceField(field({ type: "integer", value: "-3" }))).toEqual({ ok: true, value: -3 });
    expect(coerceField(field({ type: "integer", value: "+3" }))).toEqual({ ok: true, value: 3 });
    for (const bad of ["1.5", "1e3", "abc", "99999999999999999999"]) {
      expect(coerceField(field({ name: "n", type: "integer", value: bad }))).toEqual({ ok: false, error: "n must be a whole number" });
    }
  });

  it("numbers", () => {
    expect(coerceField(field({ type: "number", value: "1.5e3" }))).toEqual({ ok: true, value: 1500 });
    expect(coerceField(field({ name: "n", type: "number", value: "1,5" }))).toEqual({ ok: false, error: "n must be a number" });
    expect(coerceField(field({ name: "n", type: "number", value: "Infinity" }))).toEqual({ ok: false, error: "n must be a number" });
  });

  it("booleans", () => {
    for (const yes of ["true", "YES", "on", "1"]) expect(coerceField(field({ type: "boolean", value: yes }))).toEqual({ ok: true, value: true });
    for (const no of ["false", "No", "off", "0"]) expect(coerceField(field({ type: "boolean", value: no }))).toEqual({ ok: true, value: false });
    expect(coerceField(field({ name: "b", type: "boolean", value: "maybe" }))).toEqual({ ok: false, error: "b must be true or false" });
  });

  it("arrays and objects are JSON", () => {
    expect(coerceField(field({ type: "array", value: '["A", 2]' }))).toEqual({ ok: true, value: ["A", 2] });
    expect(coerceField(field({ name: "a", type: "array", value: '{"a":1}' }))).toEqual({ ok: false, error: "a must be a JSON array" });
    expect(coerceField(field({ name: "a", type: "array", value: "[1," }))).toEqual({ ok: false, error: "a must be a JSON array" });
    expect(coerceField(field({ type: "object", value: '{"robust":true}' }))).toEqual({ ok: true, value: { robust: true } });
    for (const bad of ["[]", "null", "3", "{"]) {
      expect(coerceField(field({ name: "o", type: "object", value: bad }))).toEqual({ ok: false, error: "o must be a JSON object" });
    }
  });
});

describe("formParams", () => {
  it("the parameters of workflow.run, typed, empty optional fields left out", () => {
    const fields = [
      field({ name: "input", required: true, value: "data/picks.csv" }),
      field({ name: "degree", type: "integer", value: "2" }),
      field({ name: "scale", type: "number", value: "" }),
      field({ name: "plot", type: "boolean", value: "no" }),
    ];
    expect(formParams(form({ fields, version: "1.2.0" }))).toEqual({
      ok: true,
      params: { workflow_name: "fit", version: "1.2.0", parameters: { input: "data/picks.csv", degree: 2, plot: false } },
    });
  });

  it("no version key without a version", () => {
    const result = formParams(form());
    expect(result).toEqual({ ok: true, params: { workflow_name: "fit", parameters: {} } });
    expect(result.ok && "version" in result.params).toBe(false);
  });

  it("the first refusal names its field", () => {
    const fields = [field({ name: "a", value: "x" }), field({ name: "b", type: "integer", value: "x" }), field({ name: "c", required: true })];
    expect(formParams(form({ fields }))).toEqual({ ok: false, error: "b must be a whole number", field: 1 });
  });

  it("a field named __proto__ is sent as a parameter (integrator review)", () => {
    const reply = JSON.parse('{"parameter_schema":{"properties":{"__proto__":{"type":"string"}}}}');
    const built = formFromDescribe(reply, "fit", "");
    const result = formParams({ ...built, fields: built.fields.map((one) => ({ ...one, value: "x" })) });
    expect(result.ok).toBe(true);
    const parameters = result.ok ? (result.params.parameters as Record<string, unknown>) : {};
    expect(Object.hasOwn(parameters, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(parameters)).toBe(Object.prototype);
  });

  it("no workflow", () => {
    expect(formParams(form({ workflow: "" }))).toEqual({ ok: false, error: "no workflow", field: 0 });
  });
});
