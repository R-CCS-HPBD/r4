/**
 * Session-start venue picker (P2, plan 2026-09-09 §4.2): where should this
 * session run — Local (this machine, dies with r4) or Server/frontend
 * (platform server, survives disconnect).
 *
 * The Server option is gated on the list_sessions journal probe
 * (remote_available / remote_reason): unreachable → disabled WITH the reason
 * rendered on the row (never a dead button without a reason, §6 risk 3).
 * Choice rides the initialize RPC's additive venue param (see newSession),
 * after the web-access question (ADR-099 D-2, web-access-overlay.tsx).
 */

import { For, Show, createMemo, createSignal, onMount } from "solid-js";
import { useTerminalDims } from "../lib/terminal-dims";
import type { KeyEvent } from "@opentui/core";
import { workspace, actions } from "../stores";
import { palette } from "../themes";
import { KeyTrap } from "./key-trap";
import { handleListKey, clampIndex } from "../lib/selectable-list";
import { venuePickerOptions, type VenuePickerOption } from "../lib/session-filters";
import { VENUE_CONSEQUENCE_INDENT, venuePickerLayout, venueRefusalLine } from "../lib/venue-picker-lines";
import { probeSessionRemote } from "../bridge/session-bridge";
import { Floating } from "../ui/Floating";

export function VenuePickerOverlay() {
  const [probing, setProbing] = createSignal(true);
  const [options, setOptions] = createSignal<VenuePickerOption[]>(
    venuePickerOptions(false, "asking the session service…"),
  );
  const [cursor, setCursor] = createSignal(0);
  /** The answer to the key of an unavailable option, shown in the box. */
  const [refusal, setRefusal] = createSignal("");
  const dims = useTerminalDims();
  // Sized to its content (stab-focus, 2026-10-21): a fixed box squeezed
  // the option rows over each other at 80x24. The lines wrap to the box
  // (lib/venue-picker-lines.ts); a short terminal drops the consequence
  // lines instead.
  const layout = createMemo(() => venuePickerLayout(options(), dims().width, dims().height, refusal()));
  const full = () => layout().full;
  const boxRows = () => layout().rows;
  const boxTop = () => Math.max(0, Math.min(Math.floor(dims().height * 0.24), dims().height - boxRows()));

  onMount(() => {
    void (async () => {
      // T5 topic-25: probe deadline — an un-reached lane release the picker in ≤2 s
      // (before this, the bridge could hold the STOP window forever on slow networks).
      const probe = await Promise.race<{ available: boolean; reason: string }>([
        probeSessionRemote(),
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ available: false, reason: "probe timed out (2s)" }),
            2_000,
          ),
        ),
      ]);
      const next = venuePickerOptions(probe.available, probe.reason);
      setOptions(next);
      setRefusal("");
      // Pre-select the in-process default when it is usable (never a
      // disabled row — that would be a pre-confirmed dead button).
      const preferred = next.findIndex(
        (o) => o.choice === workspace.lastVenueChoice && !o.disabled,
      );
      setCursor(preferred >= 0 ? preferred : next.findIndex((o) => !o.disabled));
      setProbing(false);
    })();
  });

  const title = createMemo(() =>
    probing() ? "where should this session run? (probing server…)" : "where should this session run?",
  );

  const choose = (option: VenuePickerOption | undefined) => {
    if (!option) return;
    if (option.disabled) {
      // Disabled with reason — the row shows it; the keypress re-tells it
      // in the box (a transcript notice lay under the chooser, unread).
      setRefusal(venueRefusalLine(option));
      return;
    }
    actions.setLastVenueChoice(option.choice);
    actions.closeVenuePicker();
    // ADR-099 D-2 (M-4): the user chooses the agent's web access next, for a
    // local and a remote session alike. Local: the answer rides the
    // initialize call that creates the session. Server: the question offers
    // what the caps allow, then the remote source picker (ADR-046 A2) creates
    // the session with the answer and calls session.venue_start.
    actions.openWebAccessPrompt(
      option.choice === "frontend"
        ? { purpose: "new-remote", remote: true }
        : { purpose: "new-local", remote: false, venue: option.choice },
    );
  };

  const onKey = (event: KeyEvent) => {
    const name = String(event.name ?? "").toLowerCase();
    // Direct letters choose without moving the cursor (opencode grammar).
    if (name === "l" || name === "f" || name === "c") {
      event.preventDefault();
      choose(options().find((o) => o.key === name));
      return;
    }
    handleListKey(event.name, {
      selected: cursor(),
      length: options().length,
      ctrl: false,
      onMove: (index) => {
        event.preventDefault();
        setCursor(clampIndex(index, options().length));
      },
      onEnter: (index) => {
        event.preventDefault();
        choose(options()[index]);
      },
      onEscape: () => {
        event.preventDefault();
        actions.closeVenuePicker();
      },
    });
  };

  return (
    <Floating
      position="absolute"
      width="64%"
      height={boxRows()}
      left="18%"
      top={boxTop()}
      title={title()}
      flexDirection="column"
      padding={1}
    >
      <box flexDirection="column" flexGrow={1} overflow="hidden">
        <For each={options()}>
          {(option, idx) => {
            const focused = () => idx() === cursor();
            const lines = () => layout().options[idx()] ?? { head: [], consequence: [] };
            const fg = () => (option.disabled ? palette.fgDim : focused() ? palette.fgBright : palette.fg);
            return (
              <box flexDirection="column" flexShrink={0} marginBottom={full() ? 1 : 0}>
                <box
                  flexDirection="column"
                  width="100%"
                  flexShrink={0}
                  backgroundColor={focused() ? palette.bgHover : undefined}
                  onMouseDown={() => {
                    setCursor(idx());
                    choose(option);
                  }}
                >
                  <For each={lines().head}>
                    {(line, row) => (
                      <box height={1} width="100%" overflow="hidden">
                        <text fg={fg()}>{`${row() === 0 && focused() ? "▸" : " "} ${line}`}</text>
                      </box>
                    )}
                  </For>
                </box>
                <Show when={full()}>
                  <For each={lines().consequence}>
                    {(line) => (
                      <box height={1} width="100%" overflow="hidden" paddingLeft={VENUE_CONSEQUENCE_INDENT}>
                        <text fg={palette.fgDim}>{line}</text>
                      </box>
                    )}
                  </For>
                </Show>
              </box>
            );
          }}
        </For>
      </box>
      <For each={layout().footer}>
        {(line) => (
          <box height={1} width="100%" overflow="hidden" flexShrink={0}>
            <text fg={palette.fgDim}>{line}</text>
          </box>
        )}
      </For>
      <box height={1} width={1} overflow="hidden">
        <KeyTrap focused onKeyDown={onKey} />
      </box>
    </Floating>
  );
}
