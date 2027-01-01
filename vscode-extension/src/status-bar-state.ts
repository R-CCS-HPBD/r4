/**
 * What the R4 status bar item and its menu say (review 2026-12-30). Pure: no
 * `vscode` import, so the item, the menu and the unit tests share it.
 *
 * The item always says to what it is connected and as whom; a server that
 * does not answer reads "Cannot reach", never "Authenticated"; an expired
 * sign-in reads "Sign in again".
 */

/** How the server answered the last probe. */
export type Reach = "ok" | "unauthorized" | "unreachable";

export interface StatusInput {
  /** A server address and a credential are stored. */
  configured: boolean;
  /** The client for that server exists. */
  hasClient: boolean;
  /** The client is being made now (activation, a sign-in, a source switch). */
  connecting?: boolean;
  reach?: Reach;
  source?: string;
  account?: string;
  url?: string;
}

export interface StatusView {
  text: string;
  tooltip: string;
  command: string;
  /** Shown on the warning background. */
  warning: boolean;
}

export const ACCOUNT_COMMAND = "r4.account";
const LOGIN_COMMAND = "r4.login";

/** The server's name for the item and the lists' rows: the source's name, else the address's host. */
export function serverName(input: { source?: string; url?: string }): string {
  if (input.source) return input.source;
  try {
    return new URL(input.url ?? "").host || "the R4 server";
  } catch {
    return "the R4 server";
  }
}

function asAccount(input: StatusInput): string {
  return input.account ? ` as ${input.account}` : "";
}

function connectedView(input: StatusInput): StatusView {
  const who = input.account ? ` · ${input.account}` : "";
  return {
    text: `$(cloud) R4: ${serverName(input)}${who}`,
    tooltip: `Signed in to ${input.url ?? serverName(input)}${asAccount(input)}. Click for account and source.`,
    command: ACCOUNT_COMMAND,
    warning: false,
  };
}

function unreachableView(input: StatusInput): StatusView {
  return {
    text: `$(warning) R4: Cannot reach ${serverName(input)}`,
    tooltip: `Signed in${asAccount(input)}, but ${input.url ?? serverName(input)} does not answer. Click to retry or to choose another source.`,
    command: ACCOUNT_COMMAND,
    warning: true,
  };
}

function expiredView(input: StatusInput): StatusView {
  return {
    text: "$(key) R4: Sign in again",
    tooltip: `Your sign-in to ${serverName(input)} has expired. Click to sign in again.`,
    command: LOGIN_COMMAND,
    warning: true,
  };
}

const REACH_VIEWS: Record<Reach, (input: StatusInput) => StatusView> = {
  ok: connectedView,
  unauthorized: expiredView,
  unreachable: unreachableView,
};

function signedOutView(tooltip: string): StatusView {
  return { text: "$(key) R4: Sign in", tooltip, command: LOGIN_COMMAND, warning: false };
}

function connectingView(input: StatusInput): StatusView {
  return {
    text: `$(sync~spin) R4: Connecting to ${serverName(input)}…`,
    tooltip: `Connecting to ${input.url ?? serverName(input)}${asAccount(input)}.`,
    command: ACCOUNT_COMMAND,
    warning: false,
  };
}

/** No client: being made now (a state that ends), else signed out (after Logout, or a sign-in that gave none). */
function noClientView(input: StatusInput): StatusView {
  return input.connecting
    ? connectingView(input)
    : signedOutView(`Not signed in to ${serverName(input)}. Click to sign in.`);
}

export function statusView(input: StatusInput): StatusView {
  if (!input.configured) return signedOutView("Not signed in to an R4 server. Click to sign in.");
  if (!input.hasClient) return noClientView(input);
  return input.reach ? REACH_VIEWS[input.reach](input) : connectingView(input);
}

/**
 * What the lists that reported say together. Refused as signed out by any
 * of them: the sign-in has expired. "Cannot reach" only when every list
 * that reported failed: one list the server cannot serve does not make the
 * server unreachable.
 */
export function listsReach(reports: Reach[]): Reach {
  if (reports.includes("unauthorized")) return "unauthorized";
  return reports.length > 0 && reports.every((reach) => reach === "unreachable") ? "unreachable" : "ok";
}

// ── The menu a click opens ─────────────────────────────────────

export type AccountAction = "switch" | "retry" | "login" | "logout";

export interface AccountMenuItem {
  label: string;
  description?: string;
  action: AccountAction | "separator";
  /** The source a `switch` row goes to. */
  source?: string;
  /** True on the source in use: choosing it changes nothing. */
  current?: boolean;
}

export interface SourceLike {
  name: string;
  url?: string;
  gateway_url?: string;
}

function sameAddress(a: string | undefined, b: string | undefined): boolean {
  const trim = (value: string | undefined): string => (value ?? "").replace(/\/+$/, "");
  return trim(a) !== "" && trim(a) === trim(b);
}

/** The source registered for `url`: the preferred one when several share it; none when no source has it. */
export function sourceNameFor(url: string | undefined, sources: SourceLike[], preferred?: string): string | undefined {
  const same = sources.filter((source) => sameAddress(source.url ?? source.gateway_url, url));
  return (same.find((source) => source.name === preferred) ?? same[0])?.name;
}

/** The sources to choose from: the one in use first and marked, in words and with a tick. */
export function sourceMenuItems(sources: SourceLike[], current: string | undefined, mark = "current"): AccountMenuItem[] {
  const rows = sources.map((source): AccountMenuItem => {
    const isCurrent = source.name === current;
    const url = source.url ?? source.gateway_url ?? "";
    return {
      label: isCurrent ? `$(check) ${source.name}` : source.name,
      description: isCurrent ? [mark, url].filter(Boolean).join(" · ") : url,
      action: "switch",
      source: source.name,
      current: isCurrent,
    };
  });
  return [...rows.filter((row) => row.current), ...rows.filter((row) => !row.current)];
}

const SIGNED_IN_ROWS: AccountMenuItem[] = [
  { label: "$(sign-in) Sign in again", description: "choose another account or renew this one", action: "login" },
  { label: "$(sign-out) Sign out", action: "logout" },
];

/**
 * The `R4 account` menu: retry (when the server does not answer), the
 * sources, then sign in again and sign out; signed out, it offers the
 * sign-in alone (it offered "Sign out" again after a logout).
 */
export function accountMenuItems(
  sources: SourceLike[],
  current: string | undefined,
  reach: Reach | undefined,
  signedIn = true,
): AccountMenuItem[] {
  const retry: AccountMenuItem[] = signedIn && reach === "unreachable"
    ? [{ label: "$(refresh) Try again", description: "ask the server again and reload the lists", action: "retry" }]
    : [];
  const account: AccountMenuItem[] = signedIn ? SIGNED_IN_ROWS : [{ label: "$(sign-in) Sign in", action: "login" }];
  return [
    ...retry,
    ...sourceMenuItems(sources, current, signedIn ? "current" : "selected, not signed in"),
    { label: "", action: "separator" },
    ...account,
  ];
}
