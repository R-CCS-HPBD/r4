/**
 * Cards answer only by the keys they name, mounted (UX review 2026-12-30,
 * findings tui-next rubric-01, rubric-02, persona-02, persona-04; decision
 * D1). `Shell2App` headless on a fake bridge, with the type-ahead guard at
 * its real length where a test is about it.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { setActiveA11y } from "../../src/shell2/settings/active";
import { DEFAULT_A11Y } from "../../src/shell2/settings/types";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;

interface Mounted {
  setup: Setup;
  bridge: FakeBridge;
  /** Move the shell's clock on. */
  wait: (ms: number) => void;
  frame: () => Promise<string[]>;
  done: () => void;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PLAN_REQUEST = "Refit every station and write the report";

async function mount(guardMs = 0, init: Record<string, unknown> = {}, size = { width: 80, height: 24 }): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(init);
  let clock = Date.UTC(2026, 11, 30, 9, 0, 0);
  const setup = await testRender(
    () => <Shell2App bridge={bridge} onQuit={() => undefined} now={() => clock} cardGuardMs={guardMs} />,
    { ...size, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, bridge, wait: (ms) => void (clock += ms), frame, done: () => setup.renderer.destroy() };
}

/** A turn that runs, then a shell command that asks first. */
async function askApproval(app: Mounted): Promise<string[]> {
  await app.setup.mockInput.typeText("fit the residuals");
  app.setup.mockInput.pressEnter();
  await app.frame();
  app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
  app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run shell command: echo probe", options: ["once", "always", "reject"] } });
  await settle();
  return app.frame();
}

const answers = (bridge: FakeBridge) => bridge.sent.filter((line) => !("cancel_turn" in line));
const plans = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "confirm_plan").map((made) => made.params);
const messages = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message").map((made) => made.params);

describe("an approval card answers only by the keys it names", () => {
  it("`abc` leaves the card open, sends nothing, and a line names the keys", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      await app.setup.mockInput.typeText("abc");
      const after = (await app.frame()).join("\n");
      expect(answers(app.bridge)).toEqual([]);
      expect(after).toContain("▸ 1 Yes, once");
      expect(after).toContain("answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card");
      for (const letter of ["y", "n"]) {
        await app.setup.mockInput.typeText(letter);
        await app.frame();
        expect(answers(app.bridge)).toEqual([]);
      }
    } finally {
      app.done();
    }
  });

  it("`wait, ` typed as the card arrives lands in the composer; the card is one row", async () => {
    const app = await mount(600);
    try {
      const card = await askApproval(app);
      expect(card.join("\n")).toContain("▸ 1 Yes, once");
      app.wait(200);
      await app.setup.mockInput.typeText("w");
      await app.frame();
      await app.setup.mockInput.typeText("ait, also check the data");
      const after = await app.frame();
      expect(answers(app.bridge)).toEqual([]);
      expect(after[22]).toBe(" › wait, also check the data");
      expect(after.join("\n")).toContain("^G to answer");
      expect(after.join("\n")).not.toContain("▸ 1 Yes, once");
      // ^G opens the card; it was opened on purpose, so its keys answer.
      app.setup.mockInput.pressKey("g", { ctrl: true });
      expect((await app.frame()).join("\n")).toContain("▸ 1 Yes, once");
      await app.setup.mockInput.typeText("1");
      await app.frame();
      expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    } finally {
      app.done();
    }
  });

  it("Enter as the card arrives approves nothing; after the guard it does", async () => {
    const app = await mount(600);
    try {
      await askApproval(app);
      app.wait(300);
      app.setup.mockInput.pressEnter();
      const early = (await app.frame()).join("\n");
      expect(answers(app.bridge)).toEqual([]);
      expect(early).toContain("the card just appeared: that key was not taken as an answer");
      app.wait(1_000);
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    } finally {
      app.done();
    }
  });

  it("always is asked once more: 2, then Enter; Esc there goes back", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      await app.setup.mockInput.typeText("2");
      const asked = await app.frame();
      expect(answers(app.bridge)).toEqual([]);
      expect(asked.join("\n")).toContain("Yes, and do not ask again for shell commands this session? enter confirms");
      expect(asked.join("\n")).toContain("that tool then runs without asking · esc goes back");
      expect(asked[23]).toContain("enter confirm · esc back");
      app.setup.mockInput.pressEscape();
      expect((await app.frame()).join("\n")).toContain("▸ 2 Yes, and do not ask again for shell commands this session");
      expect(answers(app.bridge)).toEqual([]);
      app.setup.mockInput.pressEnter();
      await app.frame();
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "always" } }]);
    } finally {
      app.done();
    }
  });

  // Review of rubric-25: at these sizes the card read `… 2 more lines`.
  for (const size of [{ width: 70, height: 15 }, { width: 60, height: 15 }]) {
    it(`${size.width}x${size.height}: the question of always is on the card, whole`, async () => {
      const app = await mount(0, {}, size);
      try {
        await askApproval(app);
        await app.setup.mockInput.typeText("2");
        const asked = (await app.frame()).join("\n");
        const words = asked.replace(/[│\n]/gu, " ").replace(/\s+/gu, " ");
        expect(words).toContain("do not ask again for shell commands this session? enter confirms");
        expect(words).toContain("that tool then runs without asking");
        expect(asked).not.toContain("more lines");
        expect(asked).not.toContain("↪");
        expect(answers(app.bridge)).toEqual([]);
        app.setup.mockInput.pressEnter();
        await app.frame();
        expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "always" } }]);
      } finally {
        app.done();
      }
    });
  }

  // Finding persona-04.
  it("the note names its answer; Tab, Enter alone approves nothing", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      app.setup.mockInput.pressTab();
      const note = await app.frame();
      expect(note.join("\n")).toContain("approve once, with note › ▌");
      expect(note.join("\n")).toContain("enter approves once and sends the note · esc back");
      expect(note[23]).toContain("enter approve once · esc back");
      app.setup.mockInput.pressEnter();
      const empty = (await app.frame()).join("\n");
      expect(answers(app.bridge)).toEqual([]);
      expect(empty).toContain("nothing sent: type the note first");
      // Esc goes back to the choices: the user picks No there.
      app.setup.mockInput.pressEscape();
      await app.frame();
      app.setup.mockInput.pressArrow("down");
      app.setup.mockInput.pressArrow("down");
      app.setup.mockInput.pressTab();
      app.wait(30_000); // the toast is over: the footer names the keys again
      let refusal = await app.frame();
      for (let step = 0; step < 20 && !refusal[23]?.includes("esc back"); step += 1) refusal = await app.frame();
      expect(refusal.join("\n")).toContain("reject, with note › ▌");
      expect(refusal[23]).toContain("enter reject · esc back");
      await app.setup.mockInput.typeText("not now");
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
    } finally {
      app.done();
    }
  });
});

describe("a plan card never ends in autopilot by accident", () => {
  const PLAN = { interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: PLAN_REQUEST };

  it("opens on `ask before each tool`, autopilot last; Enter alone keeps manual approval", async () => {
    const app = await mount(0, PLAN);
    try {
      const card = (await app.frame()).join("\n");
      expect(card).toContain("▸ 1 run it — ask before each tool");
      expect(card).toContain("4 run on autopilot — tools run without asking");
      expect(card).not.toContain("▸ 4");
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(plans(app.bridge)).toEqual([{ action: "execute_ask" }]);
    } finally {
      app.done();
    }
  });

  // Finding persona-02, the verifier's exact sequence.
  it("Esc, `fx pla`, `n`, ` second try`, Enter: the revise is confirmed, never autopilot", async () => {
    const app = await mount(0, PLAN);
    try {
      await app.frame();
      app.setup.mockInput.pressEscape();
      expect((await app.frame()).join("\n")).toContain("revise? enter confirms");
      await app.setup.mockInput.typeText("fx pla");
      const typed = (await app.frame()).join("\n");
      expect(typed).toContain("revise? enter confirms");
      expect(typed).toContain("enter confirms · esc goes back · ^G leaves the card");
      await app.setup.mockInput.typeText("n");
      // `n` is not Esc: the stage stays.
      expect((await app.frame()).join("\n")).toContain("revise? enter confirms");
      await app.setup.mockInput.typeText(" second try");
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(plans(app.bridge)).toEqual([{ action: "keep_planning" }]);
      expect(messages(app.bridge)).toEqual([]);
    } finally {
      app.done();
    }
  });

  it("letters on the plan card answer nothing and say so", async () => {
    const app = await mount(0, PLAN);
    try {
      await app.frame();
      await app.setup.mockInput.typeText("yax");
      const after = (await app.frame()).join("\n");
      expect(plans(app.bridge)).toEqual([]);
      expect(after).toContain("answer with 1-4 or ↑↓ enter · esc revise · ^G leaves the card");
    } finally {
      app.done();
    }
  });
});

// Review of slice 1 (2026-12-30).
describe("a hint names the keys of the stage on screen, and only that one", () => {
  it("a wrong key in the confirm, then Esc: the footer names the keys of the choices again", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      app.setup.mockInput.pressEscape();
      await app.frame();
      await app.setup.mockInput.typeText("y");
      expect((await app.frame()).join("\n")).toContain("enter confirms · esc goes back · ^G leaves the card");
      app.setup.mockInput.pressEscape();
      const back = await app.frame();
      expect(back.join("\n")).toContain("▸ 1 Yes, once");
      expect(back.join("\n")).not.toContain("enter confirms · esc goes back");
      expect(back[23]).toContain("1-3 or ↑↓ enter");
      expect(back[23]).toContain("esc reject");
    } finally {
      app.done();
    }
  });

  it("`type the note first` goes once the note has text", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      app.setup.mockInput.pressTab();
      await app.frame();
      app.setup.mockInput.pressEnter();
      expect((await app.frame()).join("\n")).toContain("nothing sent: type the note first");
      await app.setup.mockInput.typeText("ok");
      const typed = await app.frame();
      expect(typed.join("\n")).not.toContain("nothing sent: type the note first");
      expect(typed[23]).toContain("enter approve once · esc back");
    } finally {
      app.done();
    }
  });
});

describe("a paste on a card is never dropped in silence", () => {
  it("as the card arrives it lands in the composer and approves nothing", async () => {
    const app = await mount(600);
    try {
      await askApproval(app);
      app.wait(200);
      await app.setup.mockInput.pasteBracketedText("wait, also check the data");
      const after = await app.frame();
      expect(answers(app.bridge)).toEqual([]);
      expect(after[22]).toBe(" › wait, also check the data");
      expect(after.join("\n")).toContain("^G to answer");
    } finally {
      app.done();
    }
  });

  it("on the choices it answers nothing and a line names the keys", async () => {
    const app = await mount();
    try {
      await askApproval(app);
      await app.setup.mockInput.pasteBracketedText("1");
      const after = (await app.frame()).join("\n");
      expect(answers(app.bridge)).toEqual([]);
      expect(after).toContain("▸ 1 Yes, once");
      expect(after).toContain("answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card");
    } finally {
      app.done();
    }
  });
});

describe("every key that answers is named at 50 and 40 columns", () => {
  const PLAN = { interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: PLAN_REQUEST };

  for (const width of [50, 40]) {
    it(`an approval at ${width}x20: the choices, the confirm and the note`, async () => {
      const app = await mount(0, {}, { width, height: 20 });
      try {
        const footer = async (): Promise<string> => (await app.frame())[19] ?? "";
        await askApproval(app);
        const choose = await footer();
        expect(choose).toMatch(/1-3 (or )?↑↓ (enter|↵)/u);
        expect(choose).toContain("esc reject");
        expect(choose).toContain("f1 help");
        app.setup.mockInput.pressEscape();
        const confirm = await footer();
        expect(confirm).toMatch(/(enter|↵) confirm · esc back/u);
        app.setup.mockInput.pressEscape();
        await app.frame();
        app.setup.mockInput.pressTab();
        const note = await footer();
        expect(note).toMatch(/(enter|↵) (approve )?once · esc back/u);
      } finally {
        app.done();
      }
    });

    it(`a plan at ${width}x20 names its digits, Enter and Esc`, async () => {
      const app = await mount(0, PLAN, { width, height: 20 });
      try {
        const footer = (await app.frame())[19] ?? "";
        expect(footer).toMatch(/1-4 (or )?↑↓ (enter|↵)/u);
        expect(footer).toContain("esc revise");
      } finally {
        app.done();
      }
    });
  }

  // Review of slice 1 (round 2): with the longer mode word the footer row
  // of 40 columns has no room for even `1-3 ↑↓ ↵ · esc reject`, and in chat
  // mode the same from 36 down: the screen named no answering key at all.
  const NARROW: Array<[string, number, Record<string, unknown>]> = [
    ["autopilot at 40x20", 40, { interaction_mode: "autopilot" }],
    ["chat at 36x20", 36, {}],
    ["chat at 24x20", 24, {}],
  ];
  for (const [name, width, init] of NARROW) {
    it(`${name}: the keys get a row of their own above the footer`, async () => {
      const app = await mount(0, init, { width, height: 20 });
      try {
        const tail = async (): Promise<string> => (await app.frame()).slice(-4).join("\n");
        await askApproval(app);
        const choose = await tail();
        expect(choose).toContain("1-3 ↑↓ ↵");
        expect(choose).toContain("esc reject");
        expect(choose).toContain("f1 help");
        expect((await app.frame()).join("\n")).toContain("1 Yes, once");
        app.setup.mockInput.pressEscape();
        const confirm = await tail();
        expect(confirm).toContain("↵ confirm");
        expect(confirm).toContain("esc back");
        app.setup.mockInput.pressEscape();
        await app.frame();
        app.setup.mockInput.pressTab();
        const note = await tail();
        expect(note).toContain("↵ once");
        expect(note).toContain("esc back");
      } finally {
        app.done();
      }
    });
  }

  it("the row of its own is only the last resort: none at 42 columns on autopilot", async () => {
    const app = await mount(0, { interaction_mode: "autopilot" }, { width: 42, height: 20 });
    try {
      const rows = await askApproval(app);
      expect(rows[19]).toMatch(/autopilot +1-3 ↑↓ ↵ · esc reject · f1 help$/u);
      expect(rows[18]).not.toContain("esc reject");
    } finally {
      app.done();
    }
  });

  // At 50 columns the command is cut and only PgDn shows the rest.
  it("at 50 columns the page key is still named", async () => {
    const app = await mount(0, {}, { width: 50, height: 20 });
    try {
      const rows = await askApproval(app);
      expect(rows[19]).toBe(" chat  1-3 ↑↓ ↵ · Pg↑↓ card · esc reject · f1 help");
    } finally {
      app.done();
    }
  });

  it("with the ASCII set the fewer words are ASCII: Enter stays a word", async () => {
    setActiveA11y({ ...DEFAULT_A11Y, ascii: true });
    const app = await mount(0, {}, { width: 44, height: 20 });
    try {
      const rows = await askApproval(app);
      expect(rows[19]).toBe(" chat    1-3 ^v enter - esc reject - f1 help");
      app.setup.mockInput.pressTab();
      const note = await app.frame();
      expect(note[19]).toMatch(/^ chat +enter once - esc back - f1 help$/u);
      expect(note[19]).toMatch(/^[\x20-\x7e]+$/u);
      // At 80 columns the long words fit: they are not cut to the fewest.
      app.setup.renderer.resize(80, 20);
      expect((await app.frame())[19]).toContain("enter approve once - esc back - f1 help");
    } finally {
      app.done();
      setActiveA11y();
    }
  });

  // Review of slice 1 (round 2): at 80 columns these two hints took the
  // footer row and the screen named no key that answers while they showed.
  it("a hint that would push the keys off the footer gets its own row", async () => {
    const app = await mount(600);
    try {
      await askApproval(app);
      app.wait(300);
      app.setup.mockInput.pressEnter();
      const early = await app.frame();
      expect(early[22]).toBe(" the card just appeared: that key was not taken as an answer");
      expect(early[23]).toContain("1-3 or ↑↓ enter · Pg↑↓ card · esc reject · f1 help");
      app.wait(5_000);
      app.setup.mockInput.pressArrow("down");
      await app.frame();
      app.setup.mockInput.pressTab();
      const refused = await app.frame();
      expect(refused[22]).toBe(" a note goes with a single answer: choose once or no, then tab");
      expect(refused[23]).toContain("1-3 or ↑↓ enter · Pg↑↓ card · esc reject · f1 help");
      expect(answers(app.bridge)).toEqual([]);
    } finally {
      app.done();
    }
  });

  it("at 80 columns the words are the long ones", async () => {
    const app = await mount();
    try {
      const card = await askApproval(app);
      expect(card[23]).toContain("1-3 or ↑↓ enter · Pg↑↓ card · esc reject");
    } finally {
      app.done();
    }
  });
});
