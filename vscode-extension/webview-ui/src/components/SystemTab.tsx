/**
 * System tab — backend overview, skills (loaded/not), MCP servers, slash-command catalog and session logs.
 *
 * Fetched through the ACP bridge (skills/list, mcp/servers+tools,
 * commands/list), plus the companion bridge's get_backend_dashboard and get_event_log — the same
 * surfaces the companion terminal UI shows.
 * Each slice fails independently: when the gateway has no MCP control
 * plane (public sources) the other cards still render.
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import {
  checkMcpHealth,
  refreshSystem,
  setSkillActive,
} from '@/lib/actions';
import PaneError from './PaneError';
import { useApp } from '@/state/store';
import type { MCPServerInfo, SkillEntry, SystemOverview, SystemOverviewEndpoint, SystemOverviewJob } from '@/types/protocol';

const OVERVIEW_LIST_LIMIT = 8;

function overviewText(value: unknown, fallback = 'not reported'): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function OverviewJobs({ jobs }: { jobs: SystemOverviewJob[] }): ReactElement {
  return (
    <div>
      <strong>Recent jobs</strong>
      {jobs.length === 0 ? (
        <div className="r4-studio-empty">No recent jobs.</div>
      ) : (
        <ul className="r4-studio-list" aria-label="Recent jobs">
          {jobs.slice(0, OVERVIEW_LIST_LIMIT).map((job, index) => (
            <li key={job.id ?? job.name ?? index} className="r4-studio-list-item">
              <span>
                <strong>{overviewText(job.name ?? job.id, 'unnamed job')}</strong>
                <small>{overviewText(job.type ?? job.kind, 'job')}</small>
              </span>
              <span className="r4-system-pill">{overviewText(job.status, 'unknown')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OverviewEndpoints({ endpoints }: { endpoints: SystemOverviewEndpoint[] }): ReactElement {
  return (
    <div>
      <strong>Recent endpoints</strong>
      {endpoints.length === 0 ? (
        <div className="r4-studio-empty">No recent endpoints.</div>
      ) : (
        <ul className="r4-studio-list" aria-label="Recent endpoints">
          {endpoints.slice(0, OVERVIEW_LIST_LIMIT).map((endpoint, index) => (
            <li key={endpoint.id ?? index} className="r4-studio-list-item">
              <span>
                <strong>{overviewText(endpoint.id, 'unnamed endpoint')}</strong>
                <small>{overviewText(endpoint.model)} · {overviewText(endpoint.location)}</small>
              </span>
              <span className="r4-system-pill">{overviewText(endpoint.status, 'unknown')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReadinessPill({ ready }: { ready?: boolean }): ReactElement {
  const label = ready === true ? 'ready' : ready === false ? 'not ready' : 'unknown';
  return (
    <span className={`r4-system-pill${ready === true ? ' r4-system-pill-active' : ''}`} aria-label="Readiness">
      {label}
    </span>
  );
}

function OverviewReadinessError({ error }: { error?: string }): ReactElement | null {
  if (!error) return null;
  return <div className="r4-studio-error">{error}</div>;
}

function OverviewSession({ overview }: { overview: SystemOverview }): ReactElement {
  const state = overview.state ?? {};
  const session = state.session ?? {};
  const config = state.config ?? {};
  const dashboard = overview.dashboard ?? {};
  return (
    <div className="r4-studio-detail-body">
      <div><span className="r4-studio-key">Session</span>{overviewText(session.name ?? session.id)}</div>
      <div><span className="r4-studio-key">Model</span>{overviewText(session.model ?? dashboard.model)}</div>
      <div><span className="r4-studio-key">Mode</span>{overviewText(session.interaction_mode ?? dashboard.mode)}</div>
      <div><span className="r4-studio-key">Project</span>{overviewText(config.project_id ?? dashboard.project)}</div>
    </div>
  );
}

function OverviewDetails({ overview }: { overview: SystemOverview }): ReactElement {
  const dashboard = overview.dashboard ?? {};
  const jobs = Array.isArray(dashboard.jobs) ? dashboard.jobs : [];
  const endpoints = Array.isArray(dashboard.endpoints) ? dashboard.endpoints : [];
  return (
    <>
      <OverviewReadinessError error={dashboard.readiness?.error} />
      <div className="r4-studio-hint">Session / model</div>
      <OverviewSession overview={overview} />
      <OverviewJobs jobs={jobs} />
      <OverviewEndpoints endpoints={endpoints} />
    </>
  );
}

function OverviewBody({ overview, error, loadedOnce, failed }: {
  overview?: SystemOverview;
  error?: string;
  loadedOnce: boolean;
  failed: boolean;
}): ReactElement {
  if (error) return <div className="r4-studio-error" role="alert">Overview unavailable: {error}</div>;
  if (!loadedOnce) return <div className="r4-studio-empty">{failed ? 'Not loaded.' : 'Loading system overview…'}</div>;
  if (!overview) return <div className="r4-studio-empty">No backend overview available.</div>;
  return <OverviewDetails overview={overview} />;
}

function OverviewCard(): ReactElement {
  const { system, extras } = useApp();
  const overview = system.overview;
  const failed = Boolean(extras.paneErrors.system);
  return (
    <section className="r4-studio-card r4-system-overview" aria-label="System overview">
      <div className="r4-studio-card-header">
        <span>System overview</span>
        {overview ? <ReadinessPill ready={overview.dashboard?.readiness?.ready} /> : null}
      </div>
      <OverviewBody overview={overview} error={system.errors.overview} loadedOnce={system.loadedOnce} failed={failed} />
    </section>
  );
}

// ── Skills ─────────────────────────────────────────────────────────────────

function skillStatePill(skill: SkillEntry): ReactElement {
  return skill.active ? (
    <span className="r4-system-pill r4-system-pill-active">loaded</span>
  ) : (
    <span className="r4-system-pill">not loaded</span>
  );
}

/** Tooltip for the load/unload toggle button. */
function skillToggleTitle(bound: boolean, skill: SkillEntry): string {
  if (!bound) return 'Skill toggles need a live chat session';
  return skill.active
    ? `Unload ${skill.name} from this session`
    : `Load ${skill.name} into this session`;
}

/** One skill row: name + source + state pill + load/unload toggle. */
function SkillRow(props: {
  skill: SkillEntry;
  bound: boolean;
  busy: boolean;
  onToggle: (skill: SkillEntry) => void;
}): ReactElement {
  const { skill, bound, busy, onToggle } = props;
  return (
    <li
      className="r4-studio-list-item"
      title={`${skill.description ?? skill.name}\nTools: ${(skill.tools ?? []).join(', ') || '—'}`}
    >
      <span className="r4-studio-list-title">
        {skill.name}
        <span className="r4-studio-hint"> · {skill.source ?? 'builtin'}</span>
      </span>
      {skillStatePill(skill)}
      <button
        type="button"
        className={`r4-btn${skill.active ? ' r4-btn-active' : ''}`}
        disabled={!bound || busy}
        aria-pressed={skill.active}
        title={skillToggleTitle(bound, skill)}
        onClick={() => onToggle(skill)}
      >
        {skill.active ? 'unload' : 'load'}
      </button>
    </li>
  );
}

function SkillsCard(): ReactElement {
  const { system } = useApp();
  const [busyName, setBusyName] = useState<string | null>(null);
  const bound = system.sessionBound && typeof system.skillsSessionId === 'string';

  const onToggle = (skill: SkillEntry): void => {
    if (!bound || system.skillsSessionId == null) return;
    setBusyName(skill.name);
    setSkillActive(system.skillsSessionId, skill.name, !skill.active);
    // The systemState reply clears the busy marker (list re-renders anyway).
    setTimeout(() => setBusyName(null), 1500);
  };

  return (
    <section className="r4-studio-card">
      <div className="r4-studio-card-header">
        <span>Skills ({system.skills.filter((s) => s.active).length}/{system.skills.length} loaded)</span>
        <button type="button" className="r4-btn" title="Reload skills" aria-label="Reload skills" onClick={refreshSystem}>
          ⟳
        </button>
      </div>
      {!bound && (
        <div className="r4-studio-empty">
          Start a chat session to load/unload skills. Listing shows available skills
          (none loaded until a session binds).
        </div>
      )}
      {system.errors.skills && (
        <div className="r4-studio-error">skills: {system.errors.skills}</div>
      )}
      <ul className="r4-studio-list" aria-label="Skills">
        {system.skills.map((skill) => (
          <SkillRow
            key={skill.name}
            skill={skill}
            bound={bound}
            busy={busyName === skill.name}
            onToggle={onToggle}
          />
        ))}
        {system.loadedOnce && system.skills.length === 0 && !system.errors.skills && (
          <li className="r4-studio-empty">No skills discovered</li>
        )}
      </ul>
    </section>
  );
}

// ── MCP servers ────────────────────────────────────────────────────────────

function serverKey(server: MCPServerInfo): string {
  return server.server_id ?? server.id ?? server.name;
}

function serverStatusTone(status: string): string {
  const tone = status.toLowerCase();
  if (tone === 'healthy' || tone === 'ok' || tone === 'up') return 'completed';
  if (tone === 'unhealthy' || tone === 'down' || tone === 'error') return 'failed';
  return 'pending';
}

/** Expanded section: server URL + exposed tool list. */
function McpServerTools(props: {
  server: MCPServerInfo;
  tools: Array<{ name: string; description?: string }>;
}): ReactElement {
  const { server, tools } = props;
  return (
    <div className="r4-system-tools">
      {server.url && <div className="r4-studio-hint">{server.url}</div>}
      {tools.length === 0 && (
        <div className="r4-studio-hint">No tools exposed by this server</div>
      )}
      <ul className="r4-system-tool-list">
        {tools.map((tool) => (
          <li key={tool.name} title={tool.description ?? tool.name}>
            <code>{tool.name}</code>
            {tool.description && <span className="r4-studio-hint"> — {tool.description}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One MCP server row: name/status, health trigger, expandable tool list. */
function McpServerRow(props: {
  server: MCPServerInfo;
  expanded: boolean;
  tools: Array<{ name: string; description?: string }>;
  healthBusy: boolean;
  onToggleExpand: (key: string) => void;
  onHealth: (server: MCPServerInfo) => void;
}): ReactElement {
  const { server, expanded, tools, healthBusy, onToggleExpand, onHealth } = props;
  const key = serverKey(server);
  const status = String(server.status ?? 'unknown');
  const toggle = (): void => onToggleExpand(key);
  return (
    <li className="r4-studio-list-item r4-system-server-item">
      <span
        className="r4-studio-list-title"
        title={server.description ?? server.url ?? server.name}
        onClick={toggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        }}
      >
        {server.name}
        <span className="r4-studio-hint"> · {tools.length} tools</span>
      </span>
      <span className={`r4-studio-status r4-studio-status-${serverStatusTone(status)}`}>
        {status}
      </span>
      {(server.server_id ?? server.id) && (
        <button
          type="button"
          className="r4-btn"
          disabled={healthBusy}
          title="Trigger a health check"
          onClick={() => onHealth(server)}
        >
          {healthBusy ? 'checking…' : 'health'}
        </button>
      )}
      {expanded && <McpServerTools server={server} tools={tools} />}
    </li>
  );
}

function McpCard(): ReactElement {
  const { system } = useApp();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [healthBusy, setHealthBusy] = useState<string | null>(null);

  const toolsByServer = useMemo(() => {
    const map = new Map<string, typeof system.mcpTools>();
    for (const tool of system.mcpTools) {
      const key = tool.server ?? '';
      const arr = map.get(key) ?? [];
      arr.push(tool);
      map.set(key, arr);
    }
    return map;
  }, [system.mcpTools]);

  const onHealth = (server: MCPServerInfo): void => {
    const id = server.server_id ?? server.id ?? '';
    if (!id || healthBusy) return;
    setHealthBusy(id);
    checkMcpHealth(id);
  };

  // Health replies land as a fresh systemState → clear the busy marker.
  useEffect(() => {
    setHealthBusy(null);
  }, [system.mcpServers]);

  return (
    <section className="r4-studio-card">
      <div className="r4-studio-card-header">
        <span>MCP servers ({system.mcpServers.length})</span>
        <button type="button" className="r4-btn" title="Reload MCP servers" aria-label="Reload MCP servers" onClick={refreshSystem}>
          ⟳
        </button>
      </div>
      {system.errors.mcpServers && (
        <div className="r4-studio-empty">MCP server list unavailable: {system.errors.mcpServers}</div>
      )}
      {!system.errors.mcpServers && system.loadedOnce && system.mcpServers.length === 0 && (
        <div className="r4-studio-empty">No MCP servers registered</div>
      )}
      <ul className="r4-studio-list" aria-label="MCP servers">
        {system.mcpServers.map((server) => (
          <McpServerRow
            key={serverKey(server)}
            server={server}
            expanded={expandedId === serverKey(server)}
            tools={toolsByServer.get(server.name) ?? []}
            healthBusy={healthBusy !== null}
            onToggleExpand={(key) => setExpandedId(expandedId === key ? null : key)}
            onHealth={onHealth}
          />
        ))}
      </ul>
    </section>
  );
}

// ── Slash-command catalog ─────────────────────────────────────────────────

/** What the list is, true for the program that runs the chat (review
 * 2026-12-30: it said slash commands run only in the terminal, in a view
 * that runs them). */
function CommandsNote({ backend }: { backend: string }): ReactElement {
  if (backend === 'bridge') {
    return (
      <div className="r4-studio-hint">
        These are the commands of the R4 console. In this view type <code>/</code> in the message box: the list
        there is the one that runs here.
      </div>
    );
  }
  return (
    <div className="r4-studio-hint">
      These are the commands of the R4 console (R4: Open Console in Editor). On the acp program this view answers
      /workflow, /loop, /session, /knowledge, /graph, /undo and /compact; any other / line goes to the agent as plain
      text. The bridge program runs them all here (setting r4.agent.backend).
    </div>
  );
}

function CommandsCard(): ReactElement {
  const { system, extras } = useApp();
  const grouped = useMemo(() => {
    const map = new Map<string, typeof system.commands>();
    for (const command of system.commands) {
      const arr = map.get(command.category) ?? [];
      arr.push(command);
      map.set(command.category, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [system.commands]);

  return (
    <section className="r4-studio-card">
      <div className="r4-studio-card-header">
        <span>Commands</span>
      </div>
      <CommandsNote backend={extras.backend} />
      {system.errors.commands && (
        <div className="r4-studio-error">commands: {system.errors.commands}</div>
      )}
      {grouped.map(([category, commands]) => (
        <div key={category} className="r4-system-command-group">
          <div className="r4-studio-key">{category}</div>
          <ul className="r4-system-tool-list">
            {commands.map((command) => (
              <li key={command.name}>
                <code>/{command.name}</code>
                <span className="r4-studio-hint"> — {command.help}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

// ── Session logs ────────────────────────────────────────────────────────────

/** The r4 acp program keeps no session log: the card says so in one
 * sentence, with no Refresh that could only fail (Help on acp says nothing
 * of session logs either). */
function NoSessionLogsCard(): ReactElement {
  return (
    <section className="r4-studio-card r4-system-logs-card">
      <div className="r4-studio-card-header">
        <span>Session logs</span>
      </div>
      <div className="r4-studio-empty">
        Session logs are kept by the bridge program only. To use it, run "R4: Choose Agent Backend" from the Command Palette.
      </div>
    </section>
  );
}

function SessionLogsCard(): ReactElement {
  const { extras } = useApp();
  return extras.backend === 'acp' ? <NoSessionLogsCard /> : <BridgeSessionLogsCard />;
}

function BridgeSessionLogsCard(): ReactElement {
  const { system, extras } = useApp();

  return (
    <section className="r4-studio-card r4-system-logs-card">
      <div className="r4-studio-card-header">
        <span>Session logs ({system.logs.length})</span>
        <button
          type="button"
          className="r4-btn"
          title="Refresh session logs"
          aria-label="Refresh session logs"
          onClick={refreshSystem}
        >
          ⟳
        </button>
      </div>
      {system.errors.logs && (
        <div className="r4-studio-error" role="alert">
          logs: {system.errors.logs}
        </div>
      )}
      {!system.loadedOnce && !system.errors.logs && (
        <div className="r4-studio-empty">{extras.paneErrors.system ? 'Not loaded.' : 'Loading session logs…'}</div>
      )}
      {system.loadedOnce && !system.errors.logs && system.logs.length === 0 && (
        <div className="r4-studio-empty">No session events yet.</div>
      )}
      {system.logs.length > 0 && (
        <ul className="r4-system-tool-list r4-system-log-list">
          {system.logs.map((event, index) => (
            <li key={event.id ?? index} className="r4-system-log-event">
              <time dateTime={event.timestamp}>{event.timestamp || 'unknown timestamp'}</time>
              <span className="r4-system-pill">{event.event_type || 'event'}</span>
              <span>{event.message || '(no message)'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── Tab root ───────────────────────────────────────────────────────────────

export default function SystemTab(): ReactElement {
  const { system, extras } = useApp();
  // Loading, failed and loaded are three displays (D4): a failure is said
  // once, at the top, with Retry; the cards below then do not say "Loading".
  const failed = Boolean(extras.paneErrors.system);
  const loading = !system.loadedOnce && !failed;

  useEffect(() => {
    refreshSystem();
  }, []);

  return (
    <div className="r4-studio r4-system-tab">
      <PaneError pane="system" onRetry={refreshSystem} />
      <div className="r4-system-columns">
        <div className="r4-system-column">
          <OverviewCard />
          <SkillsCard />
        </div>
        <div className="r4-system-column">
          <McpCard />
          <CommandsCard />
        </div>
      </div>
      <SessionLogsCard />
      {loading && <div className="r4-studio-empty">Loading system state…</div>}
    </div>
  );
}
