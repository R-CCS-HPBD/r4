/**
 * The shell2 composer (UI overhaul plan 2026-11-24 §2.2 and §2.7, lane
 * UX-S2): the queued rows, the completion popup and the prompt row with a
 * multi-line input that grows to 8 rows.
 *
 * All behaviour is in `model.ts`; this file binds it to OpenTUI's textarea
 * and draws the rows of `render.ts`. It reads its host through
 * `props.host` and reports through `props.events` (types.ts): no store is
 * imported here.
 */

import type { KeyEvent, PasteEvent, TextareaRenderable } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";

import { COMPOSER_MAX_ROWS, type Row, type Span, asciiRow } from "../../../../r4-console-core/src/render";
import { promptMark } from "../../../../r4-console-core/src/render/chrome";
import { activeA11y, shownText } from "../settings/active";
import { themed } from "../thread/styles";
import { createComposerModel } from "./model";
import { defaultComposerPorts } from "./ports";
import { assistRows, promptRows, queuedComposerRows } from "./render";
import { textareaEditor } from "./textarea-editor";
import type { ComposerPorts, ComposerProps } from "./types";

/** Control characters a paste may carry (an escape sequence copied from a
 * terminal, a bell); the line breaks and the tab stay. */
const PASTE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

/** A pasted block as text, without control characters: a paste that
 * becomes a chip is sent as it was pasted. */
export function pastedText(event: PasteEvent): string {
  const bytes = event.bytes;
  if (!(bytes instanceof Uint8Array)) return "";
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(PASTE_CONTROLS, "");
}

function spanColor(spanStyle: Span["style"]): string {
  if (spanStyle === "dim") return themed("fgDim");
  return spanStyle === "bold" ? themed("accent") : themed("fg");
}

/** The row in the ASCII set when that is on (`settings/active.ts`). */
function asciiShown(row: Row): Row {
  return activeA11y().ascii ? asciiRow(row) : row;
}

function RowLine(props: { row: Row }) {
  return (
    <box height={1} width="100%" flexDirection="row" overflow="hidden" flexShrink={0}>
      <For each={asciiShown(props.row).spans}>{(part) => <text fg={spanColor(part.style)}>{part.text}</text>}</For>
    </box>
  );
}

export function Composer(props: ComposerProps) {
  const renderer = useRenderer();
  const dims = useTerminalDimensions();
  let input: TextareaRenderable | undefined;
  const readOnly = () => props.host.readOnly?.() ?? null;
  const ports: ComposerPorts = {
    ...defaultComposerPorts({ suspend: () => renderer.suspend(), resume: () => renderer.resume() }),
    ...props.ports,
  };
  const model = createComposerModel({
    host: props.host,
    events: props.events,
    ports,
    // A read-only Thread unmounts the textarea: the model has no editor then.
    editor: textareaEditor(() => (readOnly() === null ? input : undefined)),
  });
  const [view, setView] = createSignal(model.view(), { equals: false });
  onCleanup(model.subscribe(() => setView(model.view())));
  props.onModel?.(model);

  onMount(() => {
    // The slash catalog loads off the first paint; a draft typed meanwhile
    // gets its rows when it lands.
    void ports.slash.prime?.().then(model.refresh, () => undefined);
  });
  createEffect(
    on(
      () => [props.host.sessionId?.() ?? "", props.host.mode()] as const,
      ([session, mode], previous) => model.modeChanged(mode, previous?.[0] === session ? previous[1] : undefined),
    ),
  );

  const focused = () => props.focused !== false;
  const width = () => props.width ?? dims().width;
  const frameView = () => ({ ...view(), readOnly: readOnly() });
  const queued = () => (props.showQueued === false ? [] : queuedComposerRows(props.host.queued(), width()));
  const aboveRows = () => [...queued(), ...assistRows(frameView(), width())];

  const onKey = (event: KeyEvent) => {
    if (model.key(event)) event.preventDefault();
  };
  const onPaste = (event: PasteEvent) => {
    if (model.paste(pastedText(event))) event.preventDefault();
  };
  // A read-only Thread has no input to focus: its keys come from here.
  useKeyboard((event) => {
    if (focused() && readOnly() !== null) onKey(event);
  });

  return (
    <box flexDirection="column" width="100%" flexShrink={0}>
      <For each={aboveRows()}>{(row) => <RowLine row={row} />}</For>
      <Show when={readOnly() === null} fallback={<RowLine row={promptRows(frameView(), "", width())[0] as Row} />}>
        <box flexDirection="row" width="100%" flexShrink={0}>
          {/* ` › `, or ` $ ` while the draft is a `!command` (audit G35). */}
          <text fg={view().shell ? themed("accent") : themed("fg")}>{shownText(promptMark(view().shell ? "!" : "").text)}</text>
          <textarea
            ref={(el: TextareaRenderable) => {
              input = el;
              // Back from a read-only Thread: the new input shows the draft
              // the model kept.
              model.restore();
            }}
            focused={focused()}
            flexGrow={1}
            minHeight={1}
            maxHeight={COMPOSER_MAX_ROWS}
            wrapMode="word"
            placeholder={props.invite === false ? "" : shownText(view().placeholder)}
            placeholderColor={themed("fgDim")}
            textColor={themed("fgBright")}
            onKeyDown={onKey}
            onPaste={onPaste}
            onContentChange={model.edited}
          />
        </box>
      </Show>
    </box>
  );
}
