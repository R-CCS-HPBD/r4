/** `set_reasoning_effort` replies as r4/companion/ui/effort_bridge.py words them. */
import type { RpcResultMap } from "../../src/bridge/rpc-types.gen";

type EffortReply = RpcResultMap["set_reasoning_effort"];

export const EFFORT_BASE: EffortReply = {
  effort: "",
  asked: null,
  model: "kimi",
  message: "effort: none sent to kimi (nothing set for this session)",
  state: {} as EffortReply["state"],
};

/** A reply whose state carries the effort it names. */
export function effortReply(over: Partial<EffortReply>): EffortReply {
  const reply = { ...EFFORT_BASE, ...over };
  return { ...reply, state: { session: { reasoning_effort: reply.effort } } as EffortReply["state"] };
}
