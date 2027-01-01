/**
 * The body of the team-up viewer (2026-12-24, next-shell parity wave; audit
 * TEAM-1, TEAM-5, TEAM-7): every fact the classic Team detail overlay had.
 * The team's status and iteration, per role `status · model · sent N`, its
 * task, its last error and its last fact; for one role its last answer
 * whole, what it did, and its prompt with where the prompt came from.
 *
 * Pure: a `TeamView` in, lines out. A row wider than the viewer wraps
 * (`wrapLine`), never cut: what a role said is the point of the page.
 * Every text off the wire is made safe here (`safe`).
 */

import { wrapProseLine } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { type GlyphOptions, type Line, SEP, type Span, formatClockSeconds, formatStamp, safeText, span, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { cleanText } from "./clean";
import { type EventView, type TeamRoleView, type TeamView, teamState } from "./targets-team";
import { wrapLine } from "./wrap";

/** A row under a role or a section starts this far in... */
export const ROW_INDENT = 2;
/** ...and what belongs to that row (its task, its last fact) this far. */
export const DETAIL_INDENT = 6;
export const NO_ROLES = "no role has reported yet";
export const NO_ANSWER = "no answer reached this console yet";

/** One text off the wire, safe to paint. */
export function safe(text: string): string {
  return safeText(cleanText(text));
}

export function blank(): Line {
  return { spans: [] };
}

/** `roles (4)`: a section's title row. */
export function title(text: string): Line {
  return { spans: [span(text, "bold")] };
}

/** The day and the time, local at `tz` minutes east of UTC; "" for no time.
 * 2026-12-25: a team or a loop may be days old, and `00:00` alone did not
 * say of which day. */
export function moment(at: number | null, tz: number): string {
  return at === null ? "" : formatStamp(at, tz);
}

/** Parts joined by the separator, the empty ones left out. */
export function parts(...texts: readonly string[]): string {
  return texts.filter((text) => text !== "").join(SEP);
}

/**
 * A dim lead and its text as rows: the first row has the whole width, the
 * later ones hang `hang` columns in. (`wrapLine` narrows the first row by
 * the hang too; in a 44-column viewer a role's last words lost a fifth of
 * their row to it.)
 */
export function hanging(lead: string, text: string, width: number, hang: number): Line[] {
  const flat = text.replace(/\s+/gu, " ").trim();
  const first = wrapProseLine(flat, Math.max(1, width - lead.length))[0] ?? "";
  const rest = flat.slice(first.length).trim();
  const head: Line = { spans: [span(lead, "dim"), span(first)] };
  if (rest === "") return [head];
  const pad = " ".repeat(Math.min(hang, Math.max(0, width - 1)));
  return [head, ...wrapProseLine(rest, Math.max(1, width - pad.length)).map((row) => ({ spans: [span(pad + row)] }))];
}

/** `label: value` rows, wrapped, `indent` in; none when the value is "". */
export function labelled(label: string, value: string, width: number, indent = ROW_INDENT): Line[] {
  if (value.trim() === "") return [];
  return hanging(`${" ".repeat(indent)}${label}: `, safe(value), width, indent + 2);
}

/** Text of several lines as prose rows `indent` in; blank lines stay. */
export function prose(text: string, width: number, indent = ROW_INDENT): Line[] {
  const lead = " ".repeat(indent);
  const room = Math.max(1, width - indent);
  return cleanText(text)
    .replace(/\n+$/u, "")
    .split("\n")
    .flatMap((row) => (row.trim() === "" ? [blank()] : wrapProseLine(safeText(row), room).map((piece) => ({ spans: [span(lead + piece)] }))));
}

/** `12:04:01 pm said: …` rows, oldest first. */
export function eventLines(events: readonly EventView[], tz: number, width: number): Line[] {
  return events.flatMap((event) => {
    const when = event.at === null ? "" : `${formatClockSeconds(event.at, tz)} `;
    return hanging(`${" ".repeat(ROW_INDENT)}${when}`, safe(event.text), width, ROW_INDENT + 2);
  });
}

/** `i/max`, `i` without a maximum, "" without either. */
export function iterationText(n: number | null, max: number | null): string {
  if (n === null) return "";
  return max === null || max <= 0 ? `iter ${n}` : `iter ${n}/${max}`;
}

function statusSpans(status: string): Span[] {
  return status === "" ? [] : [span(SEP), span(plainStatus(safe(status)), teamState(status))];
}

function headLines(team: TeamView, width: number): Line[] {
  const rest = parts(iterationText(team.iteration, team.maxIterations), team.crew === "" ? "" : `crew ${safe(team.crew)}`);
  const head = [span(safe(team.name) || team.teamId, "bold"), ...statusSpans(team.status), ...(rest === "" ? [] : [span(`${SEP}${rest}`, "dim")])];
  const started = moment(team.startedAt, team.utcOffsetMin);
  const updated = moment(team.updatedAt, team.utcOffsetMin);
  const times = parts(started === "" ? "" : `started ${started}`, updated === "" ? "" : `updated ${updated}`);
  return [...wrapLine(head, width), ...(times === "" ? [] : wrapLine([span(times, "dim")], width))];
}

/** `sent 3`, with `received 2` in the one-role view. */
function countsText(role: TeamRoleView, both: boolean): string {
  return parts(role.sent === null ? "" : `sent ${role.sent}`, both && role.received !== null ? `received ${role.received}` : "");
}

function roleHead(role: TeamRoleView, options: GlyphOptions): Span[] {
  const state = teamState(role.status);
  const rest = parts(safe(role.model), countsText(role, false));
  return [
    span(`${" ".repeat(ROW_INDENT)}${stateGlyph(state, options)} `, state),
    span(safe(role.role), "bold"),
    ...statusSpans(role.status),
    ...(rest === "" ? [] : [span(`${SEP}${rest}`, "dim")]),
  ];
}

function roleRows(role: TeamRoleView, width: number, options: GlyphOptions): Line[] {
  return [
    ...wrapLine(roleHead(role, options), width, DETAIL_INDENT),
    ...labelled("task", role.task, width, DETAIL_INDENT),
    ...labelled("error", role.error, width, DETAIL_INDENT),
    ...labelled("last", role.last, width, DETAIL_INDENT),
  ];
}

function section(name: string, rows: readonly Line[]): Line[] {
  return rows.length === 0 ? [] : [blank(), title(name), ...rows];
}

function overview(team: TeamView, width: number, options: GlyphOptions): Line[] {
  const roles = team.roles.flatMap((role) => roleRows(role, width, options));
  return [
    ...headLines(team, width),
    ...labelled("last run", team.outcome, width, 0),
    ...labelled("best", team.best, width, 0),
    blank(),
    title(`roles (${team.roles.length})`),
    ...(roles.length > 0 ? roles : [{ spans: [span(`${" ".repeat(ROW_INDENT)}${NO_ROLES}`, "dim")] }]),
    ...section("recent", eventLines(team.recent, team.utcOffsetMin, width)),
  ];
}

function roleHeadLines(team: TeamView, role: TeamRoleView, width: number): Line[] {
  const head = [span(safe(role.role), "bold"), span(` of ${safe(team.name) || team.teamId}`, "dim"), ...statusSpans(role.status), ...(role.model === "" ? [] : [span(`${SEP}${safe(role.model)}`, "dim")])];
  const last = moment(role.lastActionAt, team.utcOffsetMin);
  const facts = parts(countsText(role, true), last === "" ? "" : `last action ${last}`);
  return [...wrapLine(head, width), ...(facts === "" ? [] : wrapLine([span(facts, "dim")], width))];
}

/** One role in full: its last answer, what it did, its prompt. */
function roleDetail(team: TeamView, role: TeamRoleView, width: number): Line[] {
  const answer = role.final.trim() === "" ? [{ spans: [span(`${" ".repeat(ROW_INDENT)}${NO_ANSWER}`, "dim")] }] : prose(role.final, width);
  const source = role.promptSource === "" ? "prompt" : `prompt (${role.promptSource === "override" ? "tailored to this project" : safe(role.promptSource)})`;
  return [
    ...roleHeadLines(team, role, width),
    ...labelled("task", role.task, width, 0),
    ...labelled("error", role.error, width, 0),
    blank(),
    title("last answer"),
    ...answer,
    ...section(`what it did (${role.activity.length})`, eventLines(role.activity, team.utcOffsetMin, width)),
    ...section(source, role.prompt.trim() === "" ? [] : prose(role.prompt, width)),
  ];
}

/** The team-up as display lines `width` columns wide: every role, or the
 * one `team.role` names (a name the team does not have says so, then every
 * role). */
export function teamLines(team: TeamView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  if (team.role === undefined) return overview(team, w, options);
  const role = team.roles.find((one) => one.role === team.role);
  if (role !== undefined) return roleDetail(team, role, w);
  return [{ spans: [span(`no role ${safe(team.role)} in this team-up`, "dim")] }, blank(), ...overview(team, w, options)];
}
