// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PROJECT_STORAGE_KEY } from "../companion/project";
import { firstOffer, projectOptions, typedProject } from "./ProjectPicker";
import { Shell } from "./Shell";

let saved: string | null;

beforeEach(() => {
  saved = null;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === PROJECT_STORAGE_KEY ? saved : null), setItem: () => undefined },
  });
});

const MINE = [
  { id: "default", name: "" },
  { id: "seismo-lab", name: "Seismology lab" },
];

describe("Shell", () => {
  test("one title, one main area, and one field named Project holding the saved project", () => {
    saved = "project-alpha";
    const markup = renderToStaticMarkup(<Shell title="Console"><p>Project content</p></Shell>);
    expect(markup.match(/<h1/g)).toHaveLength(1);
    expect(markup.match(/<main/g)).toHaveLength(1);
    expect(markup.match(/id="project-selector"/g)).toHaveLength(1);
    expect(markup).toContain('<label for="project-selector">Project</label>');
    // Until the list is here the field is a list of one: the saved project.
    expect(markup).toMatch(/<select id="project-selector"[^>]*aria-busy="true"[^>]*><option value="project-alpha" selected="">project-alpha<\/option><\/select>/);
    expect(markup).toContain('<p role="status" class="r4-project-note"></p>');
    expect(markup).not.toContain('role="alert"');
  });
});

describe("the project list", () => {
  test("offers the person's projects, by name and id", () => {
    expect(projectOptions(MINE, "seismo-lab")).toEqual([
      { id: "default", label: "default" },
      { id: "seismo-lab", label: "Seismology lab (seismo-lab)" },
    ]);
  });

  test("keeps a saved project that is not one of theirs, and says so", () => {
    expect(projectOptions(MINE, "my-project")).toEqual([
      { id: "my-project", label: "my-project (not in your projects)" },
      { id: "default", label: "default" },
      { id: "seismo-lab", label: "Seismology lab (seismo-lab)" },
    ]);
    expect(projectOptions([], "default")).toEqual([{ id: "default", label: "default (not in your projects)" }]);
  });

  test("a name that only repeats the id is not shown twice", () => {
    expect(projectOptions([{ id: "scratch", name: "scratch" }], "scratch")).toEqual([{ id: "scratch", label: "scratch" }]);
  });
});

describe("a typed project (the list is unavailable)", () => {
  test("is taken as typed, without the spaces around it", () => {
    expect(typedProject("  project-beta ", "default")).toEqual({ kind: "change", id: "project-beta" });
  });

  test("an empty field is refused, and the same project is no change", () => {
    expect(typedProject("   ", "default")).toEqual({ kind: "empty" });
    expect(typedProject("", "default")).toEqual({ kind: "empty" });
    expect(typedProject("default ", "default")).toEqual({ kind: "same" });
  });
});

describe("the control a page starts with", () => {
  test("is the one the last request ended with: the field stays a field when the list is unavailable", () => {
    expect(firstOffer(null)).toEqual({ status: "loading" });
    expect(firstOffer("unavailable")).toEqual({ status: "unavailable" });
    expect(firstOffer(MINE)).toEqual({ status: "ready", projects: MINE });
  });
});
