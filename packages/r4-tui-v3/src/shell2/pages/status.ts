/**
 * `/status`: the full health of the console as one document (plan section
 * 2.2: healthy connection chips are not in the footer; full health is
 * `/status`). Pure.
 *
 * Security: the `get_status` reply carries the session snapshot, whose
 * `config` holds the gateway address and a credential field. This page
 * reads an allowlist only: the readiness words below and two session
 * settings (web access, sandbox). Nothing of `config` is read, and every
 * text is drawn through the core's `safeText`, so a server cannot write a
 * control sequence to the terminal.
 */

import { type Span, SEP, pad, safeText, span } from "../../../../r4-console-core/src/render/index";
import { failedMark } from "../settings/active";
import type { SessionView } from "../../../../r4-console-core/src/view/index";
import { displayWidth } from "../sessions/render-kit";
import type { DocLine } from "./types";

export interface StatusInput {
  /** The `get_status` reply; undefined while it is asked for or when it failed. */
  reply: unknown;
  /** Why the reply is missing ("" while loading). */
  error: string;
  /** The runtime's bridge state (`up`, `starting`, `down`, `offline`). */
  bridge: string;
  /** The footer's exceptions (`umrs down`, `signed out`, …). */
  exceptions: readonly string[];
  view: SessionView;
}

/** Readiness keys shown, in order, when they hold a string, a number or a boolean. */
export const READINESS_KEYS: readonly string[] = ["mode", "status", "version", "message", "error"];
/** Readiness maps of `name → state` shown one row each. */
export const READINESS_MAPS: readonly string[] = ["checks", "components"];
const LABEL_WIDTH = 16;
const MAP_ROWS_MAX = 24;

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalar(value: unknown): string {
  if (typeof value === "string") return safeText(value).trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function heading(text: string): DocLine {
  return [span(` ${text}`, "bold")];
}

function row(label: string, value: string, style?: Span["style"]): DocLine {
  const name = safeText(label);
  return [pad(3), span(name), pad(Math.max(1, LABEL_WIDTH - displayWidth(name))), span(value === "" ? "unknown" : safeText(value), style)];
}

function readinessOf(reply: unknown): Rec | null {
  return isRec(reply) && isRec(reply.readiness) ? reply.readiness : null;
}

function readyRow(readiness: Rec | null, error: string): DocLine {
  if (readiness === null) return row("gateway", error === "" ? "asking…" : `not known: ${error}`, error === "" ? "dim" : "failed");
  const ready = readiness.ready === true;
  return row("gateway", ready ? "ready" : "not ready", ready ? "done" : "failed");
}

function mapState(value: unknown): string {
  if (isRec(value)) return scalar(value.status) || scalar(value.state) || scalar(value.ok);
  return scalar(value);
}

function mapRows(readiness: Rec): DocLine[] {
  const rows: DocLine[] = [];
  for (const key of READINESS_MAPS) {
    const map = readiness[key];
    if (!isRec(map)) continue;
    for (const [name, value] of Object.entries(map).slice(0, MAP_ROWS_MAX)) rows.push(row(name, mapState(value)));
  }
  return rows;
}

function readinessRows(readiness: Rec | null): DocLine[] {
  if (readiness === null) return [];
  const words = READINESS_KEYS.map((key) => [key, scalar(readiness[key])] as const).filter(([, value]) => value !== "");
  return [...words.map(([key, value]) => row(key, value)), ...mapRows(readiness)];
}

function sessionSetting(reply: unknown, key: "web_access" | "sandbox"): string {
  if (!isRec(reply) || !isRec(reply.state) || !isRec(reply.state.session)) return "";
  const value = reply.state.session[key];
  return isRec(value) ? scalar(value.mode) : "";
}

function sessionRows(input: StatusInput): DocLine[] {
  const session = input.view.session;
  return [
    heading("Session"),
    row("project", session.project),
    row("model", session.model),
    row("mode", session.mode),
    row("venue", session.venue),
    row("web access", sessionSetting(input.reply, "web_access")),
    row("sandbox", sessionSetting(input.reply, "sandbox")),
  ];
}

function exceptionRows(exceptions: readonly string[]): DocLine[] {
  if (exceptions.length === 0) return [heading("Exceptions"), [pad(3), span("none", "dim")]];
  return [heading("Exceptions"), ...exceptions.map((text): DocLine => [pad(3), span(`${failedMark()} ${safeText(text)}`, "failed")])];
}

/** The `/status` document. */
export function statusLines(input: StatusInput): DocLine[] {
  const readiness = readinessOf(input.reply);
  const bridgeUp = input.bridge === "up";
  return [
    heading("Connection"),
    row("bridge", input.bridge, bridgeUp ? "done" : "failed"),
    readyRow(readiness, input.error),
    ...readinessRows(readiness),
    [],
    ...sessionRows(input),
    [],
    ...exceptionRows(input.exceptions),
  ];
}

/** One line for a toast or a plain dump: `bridge up · gateway ready`. */
export function statusSummary(input: StatusInput): string {
  const readiness = readinessOf(input.reply);
  const gateway = readiness === null ? "gateway not known" : readiness.ready === true ? "gateway ready" : "gateway not ready";
  return [`bridge ${input.bridge}`, gateway, ...input.exceptions.map((text) => safeText(text))].join(SEP);
}
