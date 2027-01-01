# R4 Platform VS Code Extension

VS Code extension for the R4 / RiVault AI Platform. Provides native editor
integration with Gateway-authenticated LLM endpoints, endpoint management,
job monitoring, model browsing — and an AI research Studio
(project knowledge + research loops + UMRS workflows), right in the sidebar.

## Parity with the R4 console (2026-10-31)

The extension is catching up with the terminal console (`r4 console`), function
by function ([ADR-103](../docs/adr/103-vscode-console-parity.md),
plan).
[PARITY.md](PARITY.md) shows where each console function stands.

- **R4: Open Console in Editor** runs `r4 console` in an editor-area terminal in
  your workspace folder, so every console function is available today. VS Code
  keeps some chords for itself (Ctrl+P, for example); set
  `terminal.integrated.sendKeybindingsToShell` if you want them to reach the console.
- The agent view's chat runs on the console's backend, the companion bridge.
  `r4.agent.backend` chooses the program (`bridge` is the default; `acp` is the
  older `r4 acp` program with fewer commands), **R4: Choose Agent Backend**
  changes it and restarts the agent, and `r4.pythonPath` names the Python that
  runs `r4` if it is not found on its own. Chat tabs always use the bridge.
  (2026-12-30: this paragraph said `acp` was the default; the manifest's
  default has been `bridge`.)
- The status line names two connections. On the left, the agent: which
  program runs the chat and its state ("Agent (bridge): ready", "starting…",
  "replying…", "not running" with a Restart agent button); a click on it
  opens the setting. On the right, the platform: "Platform: 2 models",
  "no model" (signed in, no endpoint ready), "not reachable" with Reload
  (signed in, the platform did not answer), "sign in again" (the saved
  sign-in was refused) or "not signed in", the last two with a Sign in
  button. Studio, System and Knowledge say their own failures inside the
  pane, first, with Retry; they do not change the chat's status. A project
  that could not be created is said beside the picker it was typed in, and
  the id is put back. Help (the "?" action, or **R4: Show Help**)
  starts with what to do when the agent is not running. From the Command
  Palette: **R4: Restart Agent**, **R4: Open Settings**, **R4: Choose Agent
  Backend**, **R4: Show Help**. **R4: Choose Default Model** sets the model
  `@r4` uses in VS Code's Chat; it lists the same ready models as the Agent
  view's "Chat model" list.
- With `"r4.agent.backend": "bridge"` (the default) the chat runs
  on the same session, approvals and slash commands as the console:
  - Tool approvals are inline cards: `y`/Enter allow once, `n`/Esc reject;
    `a` only selects "always this session" (when the card offers it) and
    Enter then confirms it. The card shows the command, or a file edit's diff.
  - Agent questions and the plan card are inline too. The plan card shows
    the plan: `m`/Enter run asking for each tool, `n`/Esc keep planning, `a`
    then Enter run with auto-approval. After you revise a waiting plan by
    typing, the card shows the agent's latest reply and keeps the earlier
    plan one click away.
  - A key pressed just as a card appears, or while you are typing, never
    answers it.
  - Any `/command` the console's registry knows runs as typed.
  - Type while the agent answers: your message waits in the queue (shown
    above the composer) and goes when the turn ends; Stop gives it back.
  - `!command` runs in your shell in the workspace; the output shows in the
    chat and the agent gets it (keys on the line are masked).
  - `@` opens a file list from the workspace (↑↓, Tab/Enter inserts the path;
    `#L10-L20` ranges work). A large paste becomes a `[Pasted text #N]` chip
    that is sent in full; one Backspace removes a chip.
  - `/changes`, `/fork` and `/save` work as in the console. The first save
    in a window asks before it publishes to the project's knowledge graph.
  - The status bar shows the local tool sandbox (`sbx:on` / `sbx:off`) and the
    agent's web access; `/sandbox` and `/web` change them. A session with no
    web-access choice asks before its first message.
  - Chat tabs: R4: New Chat in Editor Tab (or `+` on the agent view, ⧉ on a
    chat row) opens a session in an editor tab with its own bridge, so turns
    run side by side (up to 8). `/tab` lists, switches, closes and reopens
    them; R4: Reopen Closed Chat Tab brings a closed one back. "New chat" on
    the view's own bar starts a chat in the view.
  - R4: Focus Agent (Cmd+Alt+A or Cmd+Escape; Ctrl+Alt+A or Ctrl+Escape on
    Windows and Linux) opens the R4 Agent view with the caret in its composer.
    It never opens VS Code's own Chat. Keyboard Shortcuts lists Cmd+Escape
    under the command's older name, `r4.focusChat`. A click on a Research Companion row goes there too, with the row's
    opening line in the composer (it does not replace a draft).
  - The view fits the side bar: its top bar wraps (tabs and New chat first,
    project and mode on the next line) and below 560 px Help, Reload and
    Restart agent are under "More" (a "⋯" button below 340 px). With Studio
    or System open below 640 px the pane takes the whole width (× or the Chat
    tab goes back) and Studio's cards stack. When the pane is very short (all
    seven views expanded) it keeps the tabs, New chat, the text box, Send and
    a one-line status that says the mode; "More" then also lists "Project
    and mode", which shows the project picker and the mode buttons. The rest
    comes back with height. When the agent is not running the status line
    has a "Restart agent" button beside "Agent (bridge): not running"
    ("Restart" in a very short pane); it reads "starting…" at once and, when
    the start fails, counts the failed starts beside the new cause. A chat row
    shows its name; its actions are under the name when the row is open or
    reached by keyboard, and over the row's right end while the pointer is
    on it (no row moves).
  - On a first install the Agent view is open and the Endpoints, Jobs, Models,
    MCP Tools, Workflows and Research Companion views start collapsed (a
    profile that already opened the R4 side bar keeps its own layout). Signed
    out, each of them shows "Sign in to R4".
  - A list that cannot be loaded is one row in plain words ("Cannot reach
    <source>", the name the status bar shows) with a retry; the server's raw
    answer is in the row's hover.
    A click on a job opens its details; jobs that share a name also show the
    part of their id that tells them apart.
  - Sessions on the server: `/venue start` runs this session on the server
    (you choose its web access and a pushed source; a source not pushed yet is
    pushed after you confirm). The status bar shows `remote:running · lease
    47m`; replies stream from the server, and its approvals and questions open
    as cards. `/venue stop` or ⏹ on a chat row stops it; `/venue sources`
    pushes or unpushes a source.
  - ✎ on a message (or `/rewind`) puts that prompt back in the composer;
    sending replaces the conversation from there (`/rewind cancel` keeps it).
    `/btw <question>` asks on the side, even while a reply streams; `/bg`
    lists background `!` commands; `/explain <error.id>` explains an error.
  - The `/` popup and `/help` list every command the platform knows. Enter
    runs a command typed in full and completes one you chose with ↑↓ (Tab
    always completes); a mistyped name is not run as its nearest match: the
    view offers "did you mean" and keeps your text. Esc stops a reply; Esc
    Esc on an empty composer asks whether to rewind (Enter confirms). A
    message that cannot be sent (the agent is not running) stays in the
    composer with the reason and a Restart button, and you can go on writing;
    while the agent is starting, Enter says so and keeps the text. An error that the
    platform recognises says how to fix it (`/explain <id>` for more).
    `/search-server up` starts a local search server for web search.
  - New chat starts on this computer at once; when the R4 server can also
    run chats it asks "Where should this chat run?" (This computer, or R4
    server). A chat row can also fork (⑂) or list its stored turns (≡).
  - The chat list shows where each session runs (L local, F server), its
    state and sync, filters by state / venue / archives, and exports a
    transcript to an editor tab.
  - On a message: ↻ send again, ✎ edit, ⑂ fork the session from that turn,
    ⬒ keep it in project knowledge. Cited answers show "cited N"; a source
    opens in an editor tab.
  - The files the session changed are listed above the composer: a name
    opens the diff editor, Revert (click twice) puts the file back. The
    agent's todos show there too.
  - A model picked while an answer streams applies from the next message.
    `/undo` takes your last prompt out of the session too, not only off the
    screen. Restart and the project picker act on the session in front of you.
  - If the R4 process stops, the chat says so; the next message starts it again
    in the same session.
  - `/workflow list|show|status|results`, `/loop list|status`, `/graph` and
    `/session view` open cards, in chat tabs too; `/knowledge <query>` searches.
  - Limits: one session per view (switching while a turn runs is refused; open
    the other one in a chat tab). Studio and Knowledge still use the old
    backend. The old backend's editor tools (diagnostics, the terminal tool,
    staged edits with accept/reject) are not on the bridge yet.

## Which surface for which VS Code chat (2026-12-16)

| You work in | Use |
|---|---|
| Copilot chat, edit or agent mode | an R4 model in the model picker, plus the R4 MCP servers |
| VS Code's "Local" chat | the same, or `@r4` |
| R4's own agent (sessions, approvals, research tools) | the R4 Agent view |

VS Code's Copilot agent host, the default since 1.143, does not run chat
participants, so `@r4` answers only in the Local chat, which VS Code plans to
remove in February 2027. The model picker and the MCP servers work in both.

`@r4` uses, in this order: the model chosen with `@r4 /model`, an R4 model in
the picker, `r4.defaultModel`, the first ready endpoint. It asks before it runs
a tool that can change something.

## What's new in 0.2.14

- Model picker: thinking effort and image input work again (the picker's entries
  had lost their model's traits); no effort is sent unless you pick one; token
  usage reaches Copilot's chat; a refused login says what to do.
- `@r4`: uses the R4 model you picked, streams tool calls correctly, asks before
  a changing tool runs, and shows why the Gateway refused a request.
- Jobs, MCP servers and MCP tools read what today's UMRS sends. **View Job
  Details** replaces the log view, whose route UMRS does not have.
- Agent view: the management cards work on both backends, and the bridge backend
  got the fixes listed above.

## What's new in 0.2.x

- **Research Studio panel** (Projects & Loops + Executions + Knowledge tabs)
  — chat now has a real follow-through: kick off knowledge ingestion,
  start/stop research loops, and track them visually from the sidecar.
- **Research sessions (ADR-025)** — durable investigation identity on the
  gateway. Sessions bind a topic + title + the loops under them — start one
  from the Companion ("research session…") or `/research start <goal> --session`
  on any surface that carries loops.
- **Agentic research loops (Wave 9)** — loops can advance with a bounded
  one-turn LLM decision per step on the UMRS venue (`--agentic`), mirroring
  the local research runtime's agentic path.
- **Iteration-level venue hints** — iterations may declare cluster-class
  requirements (`gpu`, `cores`, `cluster`, …) for future venue routing.
- **Gateway-linked surfaces** — CLI, Companion, and the extension share the
  same sessions/loops payload your project produces.
- **Native Model Provider** upgrades — per-model "thinking" effort picker
  when a model advertises `reasoning_effort_levels`, and automatic
  `reasoning_content` replay across agent tool loops.

## Features

- **@r4 Chat Participant** — Chat with UMRS-hosted LLM models directly in
  VS Code Chat. Supports streaming responses and conversation history.
- **Research Studio** — Project knowledge graph, loop list/live pulse,
  Studio workflow graph, and offline-preloading project cache, all in one
  sidebar webview.
- **Endpoint Management** — Sidebar tree view to list, provision, and
  teardown inference endpoints.
- **Job Monitoring** — Sidebar tree view to list jobs, view a job's attempts and
  log location (a read-only document), and cancel planned, queued or running
  jobs. **R4: View Job Details**, **R4: Cancel Job** and **R4: Retry Job** run
  from the palette ask which job; Cancel and Retry ask once before acting.
- **Workflows** — **R4: Run Workflow** offers the workflows the server lists
  (or a typed `name@version`), asks for parameters, and asks once before the
  run starts.
- **Model Browser** — Browse the UMRS model registry with scope-aware
  filtering (system/project/user).
- **Status Bar** — From startup: `R4: <source> · <account>` when the server
  answers, `R4: Cannot reach <source>` when it does not, `R4: Sign in again`
  when the sign-in has expired, `R4: Sign in` when signed out (also after
  **R4: Logout**). Signed out or with an expired sign-in, a click signs in;
  otherwise it opens the **R4 account** menu: the sources (the one in use
  marked), Try again when the server does not answer, Sign in again, Sign
  out. Signed out, the menu is still reachable as **R4: Account and Source**.
- **Agent Window MCP Tools** — Exposes R4 Platform and RAG MCP servers to
  Copilot agent mode and the VS Code Agents window.
- **Native Model Provider** — Registers UMRS-hosted LLM endpoints as native
  language models, selectable in the Copilot chat/edit/agent model picker.
  Supports streaming and tool calling.

## License

MIT — see [LICENSE](./LICENSE).

## Chat Commands

| Command | Description |
|---------|-------------|
| `@r4` | Chat with the platform LLM |
| `@r4 /models` | List available models |
| `@r4 /endpoints` | List active endpoints |
| `@r4 /jobs` | List recent jobs |
| `@r4 /tools` | List the platform's MCP tools |
| `@r4 /workflows` | List workflows |
| `@r4 /companion <capability> <question>` | Ask with a research capability's instructions |
| `@r4 /model` | Choose the model `@r4` uses |
| `@r4 /history <text>` | Search this chat |
| `@r4 /stats` | Size of this chat against the model's window |

## Setup

1. Install the extension
2. Run **R4: Login to Gateway** from the Command Palette
3. Enter your Gateway URL and API token
4. Ensure `r4-mcp` is available on your PATH, or set `r4.mcp.command`
   to the executable path

Alternatively, set `r4.gatewayUrl` in VS Code settings and the
`R4_GATEWAY_URL` environment variable.

After login, VS Code discovers two MCP servers from this extension:

- `R4 Platform` — endpoint, job, workflow, model, and platform health tools
- `R4 RAG` — `search_docs`, `list_documents`, and `rag_status`

These servers appear in Copilot agent mode and the Agents window
customizations panel. The extension passes Gateway credentials to the spawned
MCP process through environment variables, not command-line arguments.

## Using R4 Models in Copilot

There are two ways to drive Copilot chat / edit / agent on UMRS-hosted models
(e.g. `Kimi-K2.6`, `GLM-5.1`, `DeepSeek-V4-Pro`). Both require a model with a
**ready endpoint** — the model picker only lists models that currently have a
warm/active endpoint.

### Option A — Native provider (this extension)

1. Run **R4: Login to Gateway**.
2. Open the Copilot **model picker** → models appear under the **R4 Platform**
   vendor. Pick one for chat, edit, or agent mode.

On **VS Code 1.125+** (stock VS Code only), open **Chat → Manage Language Models**
(gear icon in the model picker) → **Install Model Providers** to discover
provider extensions. In **Cursor** (VS Code API ~1.105), install the `.vsix`
or marketplace build directly — the Install Model Providers button may not
be present. After installing, use the Language Models editor to **pin**,
**hide**, or filter models (`@provider:"R4 Platform"`).

Thinking models (Kimi, GLM, DeepSeek-V4, llm-jp-4, etc.) expose a
**Thinking** effort control in the model picker when the model catalog
advertises `reasoning_effort_levels` (per-model; not a fixed four-level list).
Multi-turn agent tool loops replay `reasoning_content` automatically
via in-memory cache and replay markers.

### Option B — Copilot BYOK via Custom Endpoint (no extension required)

This uses VS Code's built-in **Custom Endpoint** provider (which replaced the
deprecated *OpenAI Compatible* provider). You do not create
`chatLanguageModels.json` by hand — VS Code opens it for you during the flow.

1. Issue a long-lived JWT (admin): `... admin user add ... --issue-token
   --token-days 365 --gateway-url <gateway> --profile ai4s`.
2. In VS Code, run **Chat: Manage Language Models** (Command Palette), or open
   the Chat model picker → **Manage Language Models** (gear icon).
3. Select **Add Models** → **Custom Endpoint**.
4. Enter a group name (e.g. `R4 AI4S`), a display name, and paste the JWT as the
   **API key**. Select API type **Chat Completions**.
5. VS Code opens `chatLanguageModels.json`. Paste the config below and save. The
   `url` must be the **full** chat-completions URL
   (`<gateway>/gw/llm/v1/chat/completions`), and each `id` must match the model
   id returned by `GET <gateway>/gw/llm/v1/models`.

```json
[
  {
    "name": "R4 AI4S",
    "vendor": "customendpoint",
    "apiKey": "YOUR_R4_JWT",
    "apiType": "chat-completions",
    "models": [
      {
        "id": "Kimi-K2.6",
        "name": "Kimi-K2.6 (R4)",
        "url": "https://data0.ai.r-ccs.riken.jp/ai4s/gw/llm/v1/chat/completions",
        "toolCalling": true,
        "vision": false,
        "maxInputTokens": 253952,
        "maxOutputTokens": 8192
      },
      {
        "id": "DeepSeek-V4-Pro",
        "name": "DeepSeek-V4-Pro (R4)",
        "url": "https://data0.ai.r-ccs.riken.jp/ai4s/gw/llm/v1/chat/completions",
        "toolCalling": true,
        "vision": false,
        "maxInputTokens": 1040000,
        "maxOutputTokens": 8192
      },
      {
        "id": "GLM-5.1",
        "name": "GLM-5.1 (R4)",
        "url": "https://data0.ai.r-ccs.riken.jp/ai4s/gw/llm/v1/chat/completions",
        "toolCalling": true,
        "vision": false,
        "maxInputTokens": 194560,
        "maxOutputTokens": 8192
      }
    ]
  }
]
```

6. Pick the model from the chat model picker. If it does not appear, restart
   VS Code.

> **Config notes:**
> - `toolCalling: true` is required — models without it are hidden from the
>   agent-mode picker.
> - `maxInputTokens` should track each model's served context window (query
>   `GET <gateway>/gw/llm/v1/models` and read `max_model_len`). Leave headroom
>   for output. Current ai4s ceilings: **DeepSeek-V4-Pro 1,048,576 (1M)**,
>   Kimi-K2.6 262,144, GLM-5.1 202,752. Only DeepSeek serves a 1M window; the
>   other two are capped at their trained context and cannot be raised to 1M.
> - With **Option A (native provider)** the context window is derived from
>   `max_model_len` automatically — no per-model token config needed.
> - `apiKey` is sent as `Authorization: Bearer <JWT>`, which the Gateway
>   expects.

> **Note:** Both paths drive Copilot **chat, edit, and agent (tool calling)**
> only. Neither drives inline ghost-text completions, which stay on Copilot's
> own model.

### Utility models (no Copilot plan)

R4 defaults `chat.byokUtilityModelDefault` to `mainAgent`, so VS Code utility
flows automatically use the selected R4 model without a Copilot subscription.
You can override it with `none` or `copilot`, or choose dedicated models with:

- `chat.utilityModel` — titles, summaries, settings search
- `chat.utilitySmallModel` — commit messages, rename suggestions, intent detection

Use a fast/cheap R4 model for `chat.utilitySmallModel`.

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `r4.gatewayUrl` | `""` | Gateway URL. Overrides the active source; the credential is that of the source registered for this URL. Falls back to the active source, then `R4_GATEWAY_URL` env. |
| `r4.defaultModel` | `""` | Default model for chat. Uses first available if empty. |
| `r4.autoRefreshInterval` | `30` | Polling interval in seconds (0 to disable). |
| `r4.mcp.enabled` | `true` | Expose R4 MCP servers to Copilot agent mode and Agents window. |
| `r4.mcp.command` | `"r4-mcp"` | Command used to launch R4 MCP servers. |
| `r4.mcp.projectId` | `""` | Default RAG project ID. Falls back to `R4_PROJECT_ID`. |
| `r4.mcp.timeout` | `30` | Gateway request timeout for R4 MCP tools, in seconds. |
| `r4.debugStream` | `false` | Log raw LM stream deltas to the **R4 LM Stream** output channel. |

## Architecture

The extension is a **thin client** over Gateway HTTP APIs:

```
VS Code Extension → Gateway HTTP (/gw/*) → UMRS
```

- No direct UMRS or LiteLLM access
- API token stored in VS Code SecretStorage (never plaintext)
- Graceful offline degradation when Gateway is unreachable
- All MCP tool calls pass through Gateway policy and audit
- Agent Window integration uses VS Code's MCP provider API; it does not bypass
  Gateway or call UMRS/LiteLLM directly.

## Development

```bash
cd vscode-extension
npm install
npm run compile        # Type-check + build
npm run watch          # Watch mode (esbuild)
```

Press **F5** in VS Code to launch the Extension Development Host.

## Packaging & Installing the `.vsix`

To build a distributable `.vsix` and install it into VS Code:

```bash
cd vscode-extension
npm install                                          # first time only

# Build the production bundle and package the .vsix.
# (uses @vscode/vsce; npx fetches it on demand — no global install needed)
npx --yes @vscode/vsce package --allow-missing-repository --skip-license
# → produces r4-platform-<version>.vsix in this folder
```

Install the packaged extension:

```bash
# From the command line
code --install-extension r4-platform-<version>.vsix

# To remove a previously installed copy first
code --uninstall-extension mnagaso.r4-platform
```

Or install from the VS Code UI: **Extensions** view → `...` menu →
**Install from VSIX...** → select the `.vsix` file.

After installing, **reload the window** (Developer: Reload Window) and run
**R4: Login to Gateway** to authenticate.

> **Notes:**
> - The `.vsix` is a build artifact and is git-ignored; rebuild it from source
>   rather than committing it.
> - `npm run package` runs the same production build that `vsce package`
>   invokes via `vscode:prepublish`, so type errors fail the package step.

## Project Structure

```
src/
  extension.ts          — Entry point, wires all components
  gateway-client.ts     — HTTP client for all Gateway communication
  auth.ts               — SecretStorage-based auth management
  status-bar.ts         — Connection status indicator
  chat-participant.ts   — @r4 Chat Participant
  agent-view.ts         — Studio sidebar (projects, loops, knowledge, workflows)
  views/
    endpoints.ts        — Endpoint tree view
    jobs.ts             — Job tree view
    models.ts           — Model tree view
webview-ui/             — Studio UI (projects, loops, knowledge, workflows),
                          offline cache, offline snapshots
resources/
  r4-icon.svg           — Activity bar icon
```
