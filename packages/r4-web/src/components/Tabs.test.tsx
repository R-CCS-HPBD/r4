// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { nextTab, tabForKey, Tabs } from "./Tabs";

const IDS = ["run", "local", "sources"] as const;

describe("tab keys", () => {
  test("the arrows move to the neighbour and wrap; Home and End go to the ends", () => {
    expect(nextTab(IDS, "run", "ArrowRight")).toBe("local");
    expect(nextTab(IDS, "sources", "ArrowRight")).toBe("run");
    expect(nextTab(IDS, "run", "ArrowLeft")).toBe("sources");
    expect(nextTab(IDS, "local", "Home")).toBe("run");
    expect(nextTab(IDS, "local", "End")).toBe("sources");
  });

  test("any other key is not a tab key", () => {
    expect(nextTab(IDS, "run", "Enter")).toBeNull();
    expect(nextTab(IDS, "run", "a")).toBeNull();
    expect(nextTab(IDS, "run", "toString")).toBeNull();
  });

  test("a key held with a modifier is the browser's: Alt+Left and Cmd+Left stay Back", () => {
    const plain = { key: "ArrowLeft", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    expect(tabForKey(IDS, "sources", plain)).toBe("local");
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
      expect(tabForKey(IDS, "sources", { ...plain, [modifier]: true })).toBeNull();
    }
  });
});

describe("Tabs", () => {
  test("only the selected tab is in the tab order, and each names its panel", () => {
    const markup = renderToStaticMarkup(
      <Tabs
        label="Sections"
        prefix="media"
        tabs={[{ id: "run", label: "Run" }, { id: "local", label: "This computer" }]}
        selected="local"
        onSelect={() => {}}
      />,
    );
    expect(markup).toContain('role="tablist" aria-label="Sections"');
    expect(markup).toMatch(/id="media-run-tab"[^>]*aria-selected="false"[^>]*aria-controls="media-run-panel"[^>]*tabindex="-1"/);
    expect(markup).toMatch(/id="media-local-tab"[^>]*aria-selected="true"[^>]*aria-controls="media-local-panel"[^>]*tabindex="0"/);
  });
});
