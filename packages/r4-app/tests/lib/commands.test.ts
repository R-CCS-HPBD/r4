/** lib/commands.ts (UX review 2026-12-30, web-next-rubric-05, decision D2). */

import { describe, expect, test } from "vitest";

import {
  COMMANDS,
  COMMAND_NAMES,
  NO_HOSTED_SESSION,
  commandMenu,
  noCommandText,
  suggestion,
  venueLifecycleCommand,
  venueLifecycleNotice,
} from "../../src/lib/commands";

const names = (text: string): string[] => commandMenu(text).map((command) => command.name);

describe("commandMenu", () => {
  test("a slash alone lists every command", () => {
    expect(names("/")).toEqual([...COMMAND_NAMES]);
    expect(COMMANDS.every((command) => /^[a-z]+$/.test(command.name) && command.does !== "")).toBe(true);
  });

  test("the start of a word lists the commands that start so, case ignored", () => {
    expect(names("/he")).toEqual(["help"]);
    expect(names("/W")).toEqual(["workflows"]);
    expect(names("/stop")).toEqual(["stop"]);
    expect(names("/pa")).toEqual(["pause"]);
    expect(names("/res")).toEqual(["resume"]);
    expect(names("/x")).toEqual([]);
  });

  test("a message, a path, a sentence or a slash later in the text lists nothing", () => {
    for (const text of ["", "hello", "/home/x", "/help me", " /help", "a /help", "/he\n", "//"]) expect(names(text)).toEqual([]);
  });
});

describe("suggestion", () => {
  test("the nearest command, by its start or by a typing slip", () => {
    expect(suggestion("/hel")).toBe("help");
    expect(suggestion("/helpp")).toBe("help");
    expect(suggestion("/halp")).toBe("help");
    expect(suggestion("/model")).toBe("models");
    expect(suggestion("/modls")).toBe("models");
    expect(suggestion("/WORKFLOW")).toBe("workflows");
    expect(suggestion("/wrokflows")).toBe("workflows");
    expect(suggestion("/stopp")).toBe("stop");
    expect(suggestion("/paus")).toBe("pause");
    expect(suggestion("/resum")).toBe("resume");
  });

  test("nothing near: no suggestion (a short word two edits away is not near)", () => {
    expect(suggestion("/tmp")).toBeUndefined();
    expect(suggestion("/etc")).toBeUndefined();
    expect(suggestion("/zzzzzz")).toBeUndefined();
    expect(suggestion("/")).toBeUndefined();
  });
});

describe("venueLifecycleCommand", () => {
  test("only exact pause and resume names build venue commands for the current session", () => {
    expect(venueLifecycleCommand("pause", "s1")).toEqual({ kind: "venue.pause", sid: "s1" });
    expect(venueLifecycleCommand("resume", "s1")).toEqual({ kind: "venue.resume", sid: "s1" });
    expect(venueLifecycleCommand("stop", "s1")).toBeUndefined();
    expect(venueLifecycleCommand("paus", "s1")).toBeUndefined();
    expect(venueLifecycleCommand("pause now", "s1")).toBeUndefined();
  });

  test("without a current hosted session there is local feedback and no transport command", () => {
    for (const name of ["pause", "resume"]) {
      expect(venueLifecycleNotice(name, undefined)).toBe(NO_HOSTED_SESSION);
      expect(venueLifecycleCommand(name, undefined)).toBeUndefined();
    }
    expect(venueLifecycleNotice("pause", "s1")).toBeUndefined();
    expect(venueLifecycleNotice("stop", undefined)).toBeUndefined();
  });
});

describe("noCommandText", () => {
  test("says that nothing was sent, what it may have been and how to send it as a message", () => {
    expect(noCommandText("/hel")).toBe(
      "No command /hel: nothing was sent. Did you mean /help? To send this text as a message, add words to it.",
    );
    expect(noCommandText("/tmp")).toBe(
      "No command /tmp: nothing was sent. Type / alone to see the commands. To send this text as a message, add words to it.",
    );
  });
});
