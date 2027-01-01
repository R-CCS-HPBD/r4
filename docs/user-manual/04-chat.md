# 4. Chat & Companion

R4 provides multiple interfaces for conversational AI — from simple one-shot commands to rich interactive TUIs.

## One-Shot Chat

```bash
# Simple question
r4 chat "What is quantum computing?"

# With streaming output
r4 chat "Count from 1 to 10." --stream

# Specify model
r4 chat "Explain vLLM" --model Qwen/Qwen2.5-7B-Instruct

# With system prompt
r4 chat "Summarize this code" --system "You are a code reviewer"

# Control generation
r4 chat "Write a haiku" --temperature 0.9 --max-tokens 100
```

## Interactive Console v3

The companion's primary interactive surface is Console v3, with tool use and session management. The former JavaScript (Ink) TUI was removed.

### Launch

```bash
r4 tui install   # once per machine or client update
r4 console

# Equivalent companion entry point
r4 companion
```

The installed Console v3 binary does not require Node.js. If Console v3 is unavailable, R4 can fall back to its simpler Rich REPL (`--legacy-tui` forces this fallback).

Inside Console v3, type `/help` to inspect commands. Use `/models` to select a model, `/mode` to change interaction mode, `/trust` to adjust tool approval, and `/quit` (or Ctrl+Q twice) to exit. Plain `exit` is a prompt, not an exit command.

### One-Shot Mode

```bash
# Run a single prompt and exit without opening the console
r4 -p "Summarize this project"
```

The Console v3 launch path does not consume root `--mode`, `--allow-all-tools`/`--yolo`, `--fs-root`, `--secure`, or interactive `--model` flags. Configure these concerns inside the session. The headless launcher does not consume the tool/filesystem/security flags either.
Console v3 likewise discards `--resume` and `--skill` supplied through `r4
chat --companion` or `r4 companion`: resume sessions and activate skills inside
the console instead. Those two flags apply only when `--legacy-tui` explicitly
selects the Rich REPL fallback.

### Interaction Modes

| Mode | Description | Use Case |
|------|-------------|----------|
| `chat` | Conversational Q&A | General questions, exploration |
| `plan` | Planning and reasoning | Complex multi-step tasks |
| `autopilot` | Auto-execute tool calls | Automated workflows |

Switch modes during a session with `/mode chat`, `/mode plan`, `/mode autopilot`, or Shift+Tab while the draft is empty.

### Slash Commands

Inside the companion TUI, type `/` to see available commands:

| Command | Aliases | Description |
|---------|---------|-------------|
| `/help` | `/h`, `/?` | Show all slash commands |
| `/dashboard` | `/status`, `/refresh` | Backend overview: endpoints, jobs, MCP, models |
| `/endpoint list` | | List active endpoints |
| `/endpoint up` | `/up` | Provision or reuse an endpoint |
| `/endpoint down` | `/down` | Stop an endpoint |
| `/mcp list` | | List registered MCP servers |
| `/mcp tools` | | List all available MCP tools |
| `/rag query` | | Query indexed documents |
| `/rag upload` | | Upload a document for RAG |
| `/job list` | | List durable jobs |
| `/workflow list` | | List registered workflows |
| `/mode <mode>` | | Switch interaction mode |
| `/models` | `/model` | Show or switch the active model |
| `/skills` | `/skill` | Manage skill bundles |
| `/usage` | | Token usage and cost for this session |
| `/sessions` | `/resume` | Session management |
| `/memory` | `/mem` | Saved memory: list, add, forget, promote, off/on |
| `/health` | | Check connectivity |
| `/quit` | `/exit`, `/q` | Save session and exit |

Dozens more live in the shared registry — research (`/research`, `/project`,
`/knowledge`), governance (`/governance`, `/audit`, `/traces`), agents
(`/agent`, `/team`, `/search`), and utility commands.
See [15. TUI Reference](15-tui-reference.md) for the full table.

### Console Controls

| Control | Purpose |
|---------|---------|
| `-p / --prompt TEXT` (root CLI) | One-shot prompt and exit; does not open Console v3 |
| `/models` | Show or switch the active model |
| `/effort` | Show or set the model's reasoning effort for this session |
| `/mode <mode>` | Select `chat`, `plan`, or `autopilot` |
| `/trust` | Select autopilot and its audited approval behavior |
| `/tools` | Inspect tools available to this session |
| `/sandbox` | Inspect or change the local tool sandbox |

Console v3 tool availability and approvals still obey project policy, sandbox restrictions and server-side gates. Do not infer access from an unused root flag.

## Session Management

Sessions persist conversation history locally.

```bash
# List sessions
r4 session list

# Resume a session: start Console v3, then enter this command inside it
r4 console
/sessions resume <session-id>

# Show session details
r4 session show <session-id>

# Delete session
r4 session delete <session-id>
```

### Companion Sessions

```bash
r4 companion sessions                 # List companion sessions
r4 companion export <session-id>      # Export a session transcript
r4 session show <session-id>          # Show companion session details

# Inside Console v3:
/sessions resume <session-id>
```

For the Rich REPL fallback specifically, `r4 companion --legacy-tui --resume
<session-id>` resumes at launch. Console v3 uses `/sessions resume` instead.

## Saved Memory

*Added 2026-11-07.* The agent keeps short private notes between sessions:
who you are, how you like to work, corrections you gave it, and working notes
for the current project. Each note is one small file on your machine, never
on the server:

- **user** notes apply to every project (`~/.config/r4/memory/user/`);
- **project** notes apply to the current project
  (`~/.config/r4/memory/projects/<gateway>--<project>/`; outside a project,
  one folder per repository, shared by its worktrees).

Each turn the agent sees a one-line index of your notes (about 6,000
characters at most) and reads a note's full text only when it needs it. It
treats notes as possibly out of date.

```text
/memory                       list your notes and the lesson count
/memory add <text>            save a project note (--user for all projects,
                              --expires YYYY-MM-DD to let it lapse)
/memory show <name>           one note in full
/memory forget <name>         delete it
/memory lessons               rules the agent took from your corrections;
                              /memory lessons forget <n>, /memory lessons clear
/memory off                   this session neither reads nor saves memory;
                              /memory on turns it back on
/memory path                  where the files are
```

The agent can save notes too (`memory_write`). In chat and plan mode it asks
first. In autopilot it asks as soon as the session has read untrusted content
(web pages, documents, search results, MCP output), so text planted in a page
cannot save itself for later sessions. It never saves anything that looks
like a password or token.

**Memory is not for team rules or science.** Rules everyone on the repository
should follow belong in `R4.md` (reviewed with git); domain facts, data and
results belong in the project's knowledge. `/memory promote <name> briefing`
appends a note to `R4.md` for you to review and commit; `/memory promote <name>
knowledge <graph>` files a knowledge proposal that changes nothing until a
reviewer runs `r4 knowledge review approve <proposal>`.

The same commands work in a shell: `r4 memory list`, `r4 memory add …` (see
[13. CLI Reference](13-cli-reference.md#memory-r4-memory)). Notes saved with
older versions in `~/.config/r4/companion/memory.json` are copied into the
user notes once.

## Skills

Skills are bundled capabilities that customize companion behavior:

```bash
r4 skill list                 # List available skills
r4 skill search "chemistry"   # Search the registry
r4 skill install md-analyzer  # Install a skill
r4 skill info md-analyzer     # Show skill details
r4 skill update               # Update installed skills from sources
r4 skill scan ./my-skill      # Security-scan a skill directory
r4 skill github install org/repo  # Install from any GitHub repository
```

Activate a skill inside Console v3 before chatting:

```text
/skills on chemistry
```

## Python SDK

```python
from r4 import Client

client = Client()

# Simple chat
response = client.chat("Hello!")
print(response.content)

# Streaming
for chunk in client.chat("Tell a story", stream=True):
    print(chunk, end="", flush=True)

# With options
response = client.chat(
    "Explain vLLM",
    model="Qwen/Qwen2.5-7B-Instruct",
    temperature=0.7,
    max_tokens=500,
    system="You are a systems expert",
)

# Multi-turn with message dictionaries
response = client.chat(
    messages=[
        {"role": "system", "content": "You are helpful."},
        {"role": "user", "content": "What is R4?"},
    ]
)
print(response.content)
```

## Next Steps

- [Chapter 5 — Projects & Models](05-projects-models.md)
- [Chapter 7 — RAG](07-rag.md)
- [Chapter 15 — TUI Reference](15-tui-reference.md) for detailed TUI documentation
