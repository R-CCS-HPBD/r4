/**
 * /effort [LEVEL|default|unset]: the session's reasoning effort (ADR-129).
 * Bare opens a picker of the model's levels, as its catalog names them. The
 * bridge verb set_reasoning_effort checks a level and words every reply.
 *
 * Refused while an answer streams, like /sandbox: the bridge parks the verb
 * until the turn ends. Replies land on the tab that asked.
 */

import { applyBridgeStatePatch, mapBridgeStateToWorkspace } from "../bridge/map-state";
import { getCompanionBridge } from "../bridge/jsonl-client";
import type { RpcResultMap } from "../bridge/rpc-types.gen";
import { isOfflineBackend } from "../lib/console-mode";
import { actions, activeTab, workspace } from "../stores";
import { applyOnTab } from "../tabs/registry";
import type { SlashPickerItem } from "./slash-pickers";
import type { WaveInterceptResult } from "./wave-intercepts";

type EffortReply = RpcResultMap["set_reasoning_effort"];

/** A catalog lookup may take 10 s on the bridge. */
const TIMEOUT_MS = 30_000;

function tag(isCurrent: boolean, text = "current"): string {
  return isCurrent ? ` ← ${text}` : "";
}

/** The picker's rows: the model's levels, none, and (once one is set) unset. */
export function effortItems(reply: EffortReply): SlashPickerItem[] {
  const asked = reply.asked;
  const followed = asked === null ? "the model's default" : "current";
  const items = (reply.levels ?? []).map((level) => ({
    key: level,
    label: `${level}${tag(level === (asked ?? reply.effort), followed)}`,
  }));
  items.push({ key: "default", label: `default: send none${tag((asked ?? reply.effort) === "")}` });
  if (asked !== null) items.push({ key: "unset", label: "unset: follow the model's own default" });
  return items;
}

function openPicker(reply: EffortReply): void {
  const items = effortItems(reply);
  const listed = reply.levels_listed ? "" : "; its catalog lists no levels, so it may ignore them";
  actions.openSlashPicker({ title: `Reasoning effort of ${reply.model}${listed}`, commandPrefix: "/effort ", items });
  // Enter on the first look keeps what is set.
  actions.setSlashPickerSelection(Math.max(0, items.findIndex((item) => item.label.includes(" ← "))));
}

function show(reply: EffortReply, picker: boolean): void {
  applyBridgeStatePatch(mapBridgeStateToWorkspace(reply.state, undefined));
  if (picker && (reply.levels ?? []).length > 0) openPicker(reply);
  else actions.sendSystemNotice(picker ? `${reply.message}; this model takes no reasoning effort setting` : reply.message);
}

function refusal(args: string): string | null {
  if (/\s/.test(args)) return "usage: /effort [LEVEL|default|unset]";
  if (isOfflineBackend()) return "/effort needs a live backend";
  if (activeTab().chatStreaming) return "effort not changed: wait for the answer to finish (or stop it), then run /effort again";
  return null;
}

/** VERB_INTERCEPTS handler: `args` is the line after `/effort`. */
export async function handleEffortCommand(rawArgs: string): Promise<WaveInterceptResult> {
  const args = rawArgs.trim();
  const refused = refusal(args);
  if (refused) return { kind: "error", message: refused };
  const tabId = workspace.activeChatTabId;
  try {
    const params = args ? { effort: args } : {};
    const reply = (await getCompanionBridge().request("set_reasoning_effort", params, TIMEOUT_MS)) as EffortReply;
    // A picker acts on the active tab: after a tab switch the state is a line.
    applyOnTab(tabId, () => show(reply, !args && tabId === workspace.activeChatTabId));
    return { kind: "handled" };
  } catch (err) {
    applyOnTab(tabId, () => actions.sendSystemNotice(`effort: ${err instanceof Error ? err.message : String(err)}`));
    return { kind: "handled" };
  }
}
