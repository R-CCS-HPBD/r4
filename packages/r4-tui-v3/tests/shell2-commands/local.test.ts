/**
 * Commands shell2 answers itself (2026-12-24; audit slash.md A13, A24,
 * teams TEAM-11): `/bg` over shell2's own list of background work,
 * `/teamup list` as lines, `/teamup status <id>` as that team's Task.
 */
import { describe, expect, test } from "bun:test";

import { BACKGROUND_KEPT, BackgroundWork, NO_BACKGROUND, backgroundLines } from "../../src/shell2/commands/background";
import { LOCAL_TITLES, localLines } from "../../src/shell2/commands/local";
import { TEAM_STATUS_TIMEOUT_MS, openTeamTask } from "../../src/shell2/commands/team";

describe("BackgroundWork (A13)", () => {
  test("nothing ran: one line that says how to run something", () => {
    expect(backgroundLines(new BackgroundWork().list(), 0)).toEqual([NO_BACKGROUND]);
    // No key is promised that this console does not have.
    expect(NO_BACKGROUND).not.toContain("Ctrl+B");
  });

  test("a shell command is listed while it runs and after, newest first", () => {
    const work = new BackgroundWork();
    const first = work.shell("$ sleep 30\nsecond line", 1_000);
    const second = work.shell("$ make fit", 2_000);
    expect(backgroundLines(work.list(), 5_000)).toEqual(["background work (2):", "running   shell 3s  $ make fit", "running   shell 4s  $ sleep 30"]);
    first.ended({ exitCode: 0 }, 31_000);
    second.ended({ exitCode: 2 }, 4_000);
    expect(backgroundLines(work.list(), 60_000)).toEqual(["background work (2):", "failed    shell 2s  $ make fit  — exit 2", "done      shell 30s  $ sleep 30  — exit 0"]);
  });

  test("a stopped command and one that threw", () => {
    const work = new BackgroundWork();
    work.shell("! a", 0).ended({ exitCode: null, interrupted: true }, 1_000);
    work.shell("! b", 0).ended(null, 1_000);
    expect(work.list().map((task) => task.status)).toEqual(["stopped", "failed"]);
  });

  test("finished work is kept up to a limit; running work is never dropped", () => {
    const work = new BackgroundWork();
    const running = work.shell("! long", 0);
    for (let n = 0; n < BACKGROUND_KEPT + 5; n += 1) work.shell(`! job ${n}`, n).ended({ exitCode: 0 }, n + 1);
    const tasks = work.list();
    expect(tasks.filter((task) => task.status !== "running")).toHaveLength(BACKGROUND_KEPT);
    expect(tasks[0]?.label).toBe("! long");
    expect(tasks.at(-1)?.label).toBe(`! job ${BACKGROUND_KEPT + 4}`);
    running.ended({ exitCode: 0 }, 99);
  });
});

describe("localLines", () => {
  const host = (teams: unknown) => {
    const asked: string[] = [];
    return {
      asked,
      host: {
        request: async (method: string) => {
          asked.push(method);
          if (teams instanceof Error) throw teams;
          return teams;
        },
        background: () => [],
        now: () => 0,
      },
    };
  };

  test("/bg with no job of the session says so (2026-12-30: it reads the session's jobs)", async () => {
    const h = host({});
    expect(await localLines("bg", h.host)).toEqual([NO_BACKGROUND]);
    expect(h.asked).toEqual(["list_jobs"]);
    expect(LOCAL_TITLES.bg).toBe("/bg");
    // A bridge that cannot be asked leaves the console's own list.
    expect(await localLines("bg", host(new Error("offline")).host)).toEqual([NO_BACKGROUND]);
  });

  test("UX review 2026-12-30 (persona-12): /bg lists the jobs the agent started in the session, and where one opens", async () => {
    const h = host({ jobs: [{ id: "job-1", status: "running", task_description: "train the picker" }, { id: "job-2", status: "completed" }, { status: "running" }] });
    expect(await localLines("bg", h.host)).toEqual([
      "jobs of this session (2) · /compute lists them: enter opens one",
      "running   job   job-1  train the picker",
      "completed job   job-2",
    ]);
    const busy = { ...h.host, background: () => [{ id: 1, kind: "shell" as const, label: "$ make fit", status: "running" as const, startedAt: 0 }] };
    expect(await localLines("bg", busy)).toEqual([
      "background work (1):",
      "running   shell 0s  $ make fit",
      "",
      "jobs of this session (2) · /compute lists them: enter opens one",
      "running   job   job-1  train the picker",
      "completed job   job-2",
    ]);
  });

  test("A24: /teamup list is the teams as lines, in the classic wording", async () => {
    const h = host({ sessions: [{ session_id: "fx-team-1", name: "fx review", status: "running", iteration: 2, updated_at: "", project_id: null, roles: ["a"], max_iterations: 4 }] });
    const lines = await localLines("teams", h.host);
    expect(h.asked).toEqual(["teamup.list"]);
    expect(lines.join("\n")).toContain("fx review");
    expect(lines.join("\n")).toContain("fx-team-1");
  });

  test("a read that fails rejects (the layer names the command and the reason)", async () => {
    await expect(localLines("teams", host(new Error("bridge exited")).host)).rejects.toThrow("bridge exited");
  });
});

describe("openTeamTask (A24)", () => {
  function port(fail = "") {
    const log: string[] = [];
    return {
      log,
      port: {
        request: async (method: string, params: Record<string, unknown>, timeoutMs: number) => {
          log.push(`${method}:${JSON.stringify(params)}:${timeoutMs}`);
          if (fail !== "") throw new Error(fail);
          return { session_id: params.session_id };
        },
        openTask: (taskId: string) => void log.push(`task:${taskId}`),
        toast: (text: string) => void log.push(`toast:${text}`),
      },
    };
  }

  test("the status is read through the runtime (which makes the team a Task), then the Task is shown", async () => {
    const p = port();
    await openTeamTask(p.port, "fx-team-1");
    expect(p.log).toEqual([`teamup.status:{"session_id":"fx-team-1"}:${TEAM_STATUS_TIMEOUT_MS}`, "task:teamup:fx-team-1"]);
  });

  test("a team the server does not know: the reason, and no Task", async () => {
    const p = port("no such team-up\nTraceback");
    await openTeamTask(p.port, "fx-nope");
    expect(p.log).toHaveLength(2);
    expect(p.log[1]).toMatch(/^toast:\S+ \/teamup status fx-nope: no such team-up$/u);
  });
});
