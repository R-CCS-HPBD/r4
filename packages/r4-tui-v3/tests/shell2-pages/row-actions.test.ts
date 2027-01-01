/** The actions of a row and of a page (src/shell2/pages/row-actions.ts;
 * next-shell parity wave 2026-12-24: IC-03, IC-05, IC-11, IC-12, IC-16,
 * IC-28, slash A16, A19). Before the wave the table had four slash verbs. */

import { describe, expect, it } from "bun:test";
import { ACTION_SLASH, pageActionRow, rowActionItems, rowActionOf } from "../../src/shell2/pages/row-actions";
import { STATUS_VERBS } from "../../src/shell2/pages/status";
import { KEEP_LABEL } from "../../src/shell2/menu/confirm";
import type { PickerItem } from "../../src/shell2/pages/types";

const PROJECT: PickerItem = { id: "projects:fx-a", group: "projects", title: "FX A", detail: "", right: "", actions: ["status", "register", "delete", "nope"] };

describe("rowActionItems", () => {
  it("the verb is the title and the words are the detail, so the verb is never cut; an unknown verb gives no row", () => {
    expect(rowActionItems(PROJECT)).toEqual([
      { id: "actions:projects:status:fx-a", group: "actions", title: "status", detail: "what the server knows of fx-a", right: "" },
      { id: "actions:projects:register:fx-a", group: "actions", title: "register", detail: "fx-a on the server", right: "enter confirms" },
      { id: "actions:projects:delete:fx-a", group: "actions", title: "delete", detail: "fx-a", right: "asks once more" },
    ]);
    expect(rowActionItems({ ...PROJECT, actions: undefined })).toEqual([]);
  });

  it("every title fits the title column of a page beside the chat (15 columns)", () => {
    const rows = [
      PROJECT,
      { ...PROJECT, id: "jobs:j1", actions: ["stop", "retry", "logs"] },
      { ...PROJECT, id: "endpoints:ep-1", actions: ["stop"] },
      { ...PROJECT, id: "models:m", actions: ["default", "start"] },
      pageActionRow("sandbox", "state", "Local sandbox", ["on", "off", "default-on", "default-off"]),
      pageActionRow("status", "page", "Status", STATUS_VERBS),
    ];
    const items = rows.flatMap(rowActionItems);
    expect(items).toHaveLength(3 + 3 + 1 + 2 + 4 + STATUS_VERBS.length);
    expect(items.filter((one) => one.title.length > 15)).toEqual([]);
  });
});

describe("rowActionOf", () => {
  it("a project: its status page, register, and delete only after asking once more", () => {
    expect(rowActionOf("actions:projects:status:fx-a")).toEqual({ kind: "project-status", project: "fx-a" });
    expect(rowActionOf("actions:projects:register:fx-a")).toEqual({ kind: "rpc", method: "project_register", params: { project_id: "fx-a" }, done: "registered fx-a", failed: "fx-a not registered" });
    const asked = rowActionOf("actions:projects:delete:fx-a");
    expect(asked).toEqual({
      kind: "confirm",
      items: [
        { id: "actions:projects:keep:fx-a", group: "actions", title: "no, leave it", detail: "fx-a", right: "" },
        { id: "actions:projects:erase:fx-a", group: "actions", title: "delete", detail: "fx-a: it cannot be undone", right: "enter confirms", wrap: true },
      ],
    });
    expect(rowActionOf("actions:projects:keep:fx-a")).toEqual({ kind: "keep" });
    expect(rowActionOf("actions:projects:erase:fx-a")).toEqual({ kind: "rpc", method: "project_delete", params: { project_id: "fx-a" }, done: "deleted project fx-a", failed: "fx-a not deleted" });
  });

  it("a model: the profile default is saved (IC-05), an endpoint is started through the companion command (IC-03)", () => {
    expect(rowActionOf("actions:models:default:glm@fx")).toEqual({ kind: "rpc", method: "set_model", params: { model: "glm@fx", persist_default: true }, done: "profile default: glm@fx", failed: "profile default not saved" });
    expect(rowActionOf("actions:models:start:fx-embed")).toEqual({ kind: "slash", command: "/endpoint up fx-embed", done: "/endpoint up fx-embed: sent" });
    expect(ACTION_SLASH["models:start"]).toBe("/endpoint up");
  });

  it("the sandbox (IC-16): this session, or the default too", () => {
    expect(rowActionOf("actions:sandbox:off:state")).toEqual({ kind: "rpc", method: "session.sandbox_set", params: { mode: "off" }, done: "sandbox off", failed: "sandbox not changed" });
    expect(rowActionOf("actions:sandbox:default-on:state")).toEqual({ kind: "rpc", method: "session.sandbox_set", params: { mode: "on", default: true }, done: "sandbox on · default for new sessions", failed: "sandbox not changed" });
  });

  it("the status page: commands, pages and the authorization check", () => {
    expect(rowActionOf("actions:status:governance:page")).toEqual({ kind: "line", line: "/governance" });
    expect(rowActionOf("actions:status:sources:page")).toEqual({ kind: "line", line: "/source" });
    expect(rowActionOf("actions:status:compute:page")).toEqual({ kind: "page", page: "compute" });
    expect(rowActionOf("actions:status:authz:page")).toEqual({ kind: "authz" });
    for (const verb of STATUS_VERBS) expect(rowActionOf(`actions:status:${verb}:page`)).not.toBeNull();
  });

  it("the first verbs are kept; an id that is no action is null", () => {
    // 2026-12-25: a stop asks first, with the question of `menu/confirm.ts`.
    expect(rowActionOf("actions:endpoints:stop:ep-1")).toMatchObject({ kind: "confirm", items: [{ title: "no, leave it" }, { id: "actions:endpoints:stop-now:ep-1" }] });
    expect(rowActionOf("actions:jobs:stop:j1")).toMatchObject({ kind: "confirm", items: [{ title: "no, leave it" }, { detail: "stop this job?" }] });
    expect(rowActionOf("actions:endpoints:stop-now:ep-1")).toEqual({ kind: "slash", command: "/endpoint down ep-1", done: "/endpoint down ep-1: sent" });
    expect(rowActionOf("actions:jobs:logs:j1")).toEqual({ kind: "view", verb: "logs", taskId: "job:j1" });
    expect(rowActionOf("actions:x:y:z")).toBeNull();
    expect(rowActionOf("projects:fx-a")).toBeNull();
  });
});

// UX review 2026-12-30 (persona-12, decision D5): a job the agent started in
// the session.
describe("a session job's actions", () => {
  const row = (actions: string[]): PickerItem => ({ id: "bg:job-1", group: "bg", title: "train the picker", detail: "job-1", right: "running", actions });

  it("open, log and stop; stop asks once more, with the harmless answer first and what it ends in full", () => {
    expect(rowActionItems(row(["open", "log", "stop"])).map((one) => `${one.title} | ${one.detail} | ${one.right}`)).toEqual([
      "open | job job-1: its state; log and stop are there too | ",
      "log | job job-1: the end of its output | ",
      "stop | job job-1 | asks first",
    ]);
    expect(rowActionOf("actions:bg:open:job-1")).toEqual({ kind: "view", verb: "logs", taskId: "job:job-1" });
    expect(rowActionOf("actions:bg:log:job-1")).toEqual({ kind: "job-log", jobId: "job-1" });
    const asked = rowActionOf("actions:bg:stop:job-1");
    expect(asked).toEqual({
      kind: "confirm",
      items: [
        { id: "actions:bg:keep:job-1", group: "actions", title: KEEP_LABEL, detail: "job-1", right: "" },
        { id: "actions:bg:stop-now:job-1", group: "actions", title: "stop", detail: "job job-1: its process is ended", right: "enter confirms", wrap: true },
      ],
    });
    expect(rowActionOf("actions:bg:keep:job-1")).toEqual({ kind: "keep" });
    expect(rowActionOf("actions:bg:stop-now:job-1")).toEqual({ kind: "stop-job", jobId: "job-1" });
  });
});
