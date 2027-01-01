import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

const expectedLifecycleBindings = new Map([
  [
    "r4.tab.new",
    {
      command: "r4.tab.new",
      key: "cmd+alt+n",
      mac: "cmd+alt+n",
      win: "ctrl+alt+n",
      linux: "ctrl+alt+n",
    },
  ],
  [
    "r4.tab.reopen",
    {
      command: "r4.tab.reopen",
      key: "cmd+alt+shift+t",
      mac: "cmd+alt+shift+t",
      win: "ctrl+alt+shift+t",
      linux: "ctrl+alt+shift+t",
    },
  ],
  [
    "r4.focusAgent",
    {
      command: "r4.focusAgent",
      key: "cmd+alt+a",
      mac: "cmd+alt+a",
      win: "ctrl+alt+a",
      linux: "ctrl+alt+a",
    },
  ],
]);

test("test_contributes_chat_tab_lifecycle_keybindings", () => {
  const keybindings = manifest.contributes.keybindings;
  const lifecycleBindings = keybindings.filter((binding) =>
    expectedLifecycleBindings.has(binding.command),
  );

  assert.equal(lifecycleBindings.length, expectedLifecycleBindings.size);
  const distinctChords = new Set();
  for (const binding of lifecycleBindings) {
    assert.deepEqual(binding, expectedLifecycleBindings.get(binding.command));
    for (const field of ["key", "mac", "win", "linux"]) {
      assert.match(
        binding[field],
        /^(?:cmd|ctrl)\+alt(?:\+shift)?\+[a-z]$/,
        `${binding.command} has a valid ${field} chord`,
      );
    }
    assert.equal(binding.mac, binding.key);
    assert.equal(binding.win, binding.key.replace("cmd", "ctrl"));
    assert.equal(binding.linux, binding.win);
    distinctChords.add(binding.key);
  }
  assert.equal(distinctChords.size, expectedLifecycleBindings.size);

  assert.deepEqual(
    keybindings.filter((binding) =>
      ["r4.focusChat", "r4.insertFileRef"].includes(binding.command),
    ),
    [
      {
        command: "r4.focusChat",
        key: "cmd+escape",
        mac: "cmd+escape",
        win: "ctrl+escape",
        linux: "ctrl+escape",
      },
      {
        command: "r4.insertFileRef",
        key: "cmd+alt+k",
        mac: "cmd+alt+k",
        win: "ctrl+alt+k",
        linux: "ctrl+alt+k",
        when: "editorTextFocus",
      },
    ],
  );
});
