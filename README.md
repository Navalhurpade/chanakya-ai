# Chanakya AI

Chanakya AI is a desktop AI assistant built with Electron, React, and TypeScript. It provides an Ask mode for read-only questions and an Agent mode for completing tasks with tools, local file access, terminal commands, web search, and web-page scraping.

## Current capabilities

### Chat modes

- **Ask mode** - answers questions and can inspect files or use the internet, but cannot modify files or run shell commands.
- **Agent mode escalation** - when a request needs workspace changes or active tool use, Ask mode does not refuse or ask for permission. It calls `suggest_agent_mode` with a task-specific preview of what Agent mode will do, and the user chooses Continue in Agent mode or Stay in Ask mode. In Read-only permission mode, actions must be enabled for the conversation because Agent mode is blocked too.
- **Agent mode** - can investigate, plan, call tools, modify project files, run commands, verify results, and continue until the task is complete.
- **Structured clarification** - the assistant can pause and ask one or more single-choice, multiple-choice, text, or yes/no questions.
- **Task checklist** - Agent mode can create, review, complete, and remove checklist items while working through a multi-step task. Unfinished items are scoped to the conversation and automatically included in future turns.
- **Streaming responses** - assistant text, reasoning segments, model metadata, agent stages, and tool activity are updated in real time.
- **Run cancellation** - active generations and pending tool interactions can be cancelled.

### AI providers

Configure and switch between:

- Google Generative AI
- Groq
- OpenRouter
- OpenAI
- Anthropic
- OpenAI-compatible custom providers

Provider credentials and custom headers are stored in Electron's encrypted OS-backed user data directory. API keys and headers are not exposed to the renderer settings view.

Optional speech capabilities are configured separately per provider and never assumed from an OpenAI-compatible chat configuration:

- **Chat completions** use the provider's existing model and endpoint.
- **Speech-to-text** can be enabled independently with its own model identifier, optional `/audio/transcriptions`-style endpoint override, and request parameters.
- **Text-to-speech** can be enabled independently with its own model identifier, optional `/audio/speech`-style endpoint override, and request parameters.

By default speech capabilities reuse the provider's base URL, API key, and custom headers. Each provider card and provider form can test speech-to-text and text-to-speech independently; unavailable capabilities explain the failure instead of falling back to the chat endpoint. By default speech runs locally and offline with models bundled in the application package: Moonshine v2 Base English for speech-to-text, Kokoro-82M int8 for text-to-speech, and the `sherpa-onnx` native runtime. Model files are not stored in Git; a pre-script fetches them from the official `sherpa-onnx` releases into the ignored `resources/speech/` directory before local runs and packaging. No model downloads or Python installation are required at runtime. The local voice defaults to `am_michael` (American English, male) and can be changed between the 54 bundled Kokoro presets in **Settings → Voice**. Local speech can be disabled there to fall back to the speech capabilities configured on the selected provider. Cloud speech capabilities are configured per provider, and unavailable capabilities explain the failure instead of falling back to the chat endpoint. Speech uses reusable main-process adapters, and cloud speech credentials remain in the main process.

Audio models are configured independently. Enabling a capability defaults its model identifier to `auto`, and it can be changed to a specific model such as `neural-tts` or `whisper-1`. Text-to-speech requests use a neutral, measured default voice (`alloy`, speed `0.95`); providers that support additional fields can override them through the capability's request parameters (for example `voice`, `speed`, or `pitch`). Speech credentials stay in the main process; the renderer sends audio through validated `voice:transcribe`, `voice:synthesize`, and `voice:cancel` IPC channels.

### Voice interaction

- **Push-to-talk** - use the microphone button beside the composer to record, stop, and transcribe speech. The recognized transcription is placed in the composer so it can be reviewed, edited, and submitted through the existing Ask/Agent chat pipeline. Recording permission, unsupported, empty, too-short, and provider errors are reported in the voice status bar.
- **Continuous conversation** - the hands-free control runs Listening → Transcribing → Thinking → Speaking → Listening. Energy-based voice activity detection endpoints utterances, automatically submits completed speech through the existing chat pipeline, and resumes listening after the assistant finishes. The microphone capture is paused while the assistant is thinking and speaking so it does not capture the assistant's own output.
- **Spoken responses** - responses are converted to natural speech as they stream, with Markdown, code blocks, tables, links, and raw URLs omitted. The first completed sentence is synthesized as soon as it arrives for low latency, later sentences are batched into chunks, and playback uses one-chunk prefetch so audio starts while the model is still writing. In Agent mode, the assistant gives short spoken-friendly progress updates between tool calls, and any narration streamed before a tool call is flushed to speech immediately so it plays while the tool runs. A speaker control toggles spoken replies; text responses stream normally regardless of audio playback.
- **Voice presets** - **Settings → Voice** selects from the bundled English Kokoro presets (default `am_michael`, American English male) and can toggle local speech on or off to fall back to provider speech capabilities instead.
- **Interruption and cleanup** - Interrupt/Stop controls cancel pending speech synthesis, stop active audio playback, cancel pending voice requests, and coordinate with the existing chat run cancellation. Stopping a continuous session releases the microphone and cleans up audio resources.
- **Scope** - v1 has no wake-word detection, acoustic barge-in, or separate voice agent. Interruption while speaking is explicit through the voice controls or composer stop button.

### Google Sign-In and Google Workspace

- **Google Sign-In** uses the system browser with a localhost loopback redirect, PKCE, and a cryptographically random state value. The account name, email address, and profile picture are shown in **Settings → Google account**.
- OAuth access and refresh tokens are stored only in the Electron main process, encrypted with Electron's OS-backed `safeStorage`. Tokens and the app-owned OAuth client secret are never sent to the renderer or to the AI model.
- Turning on Google Workspace authorizes Gmail, Google Drive, and Google Calendar in one consent flow. Each service is then represented by its own internal remote MCP connection and can be connected, disconnected, or reconnected independently. A partial service failure does not take down the other services.
- Workspace tools are discovered dynamically from the official Google remote MCP servers. They reuse Chanakya's existing tool registry, Agent-only visibility, read-only blocking, and approval flow. Ask mode never exposes MCP tools.
- The internal Workspace connections are not written to `mcp-servers.dat` and do not appear in the MCP marketplace or the user's custom MCP server list.
- Signing out disconnects every Workspace MCP service before deleting the account credentials. Disconnecting a single service revokes its credentials but keeps the Google account signed in.
- The integration currently connects to each service's `/mcp/v1self` endpoint. Google requires MCP form elicitation for the full `/mcp/v1` tool set, and Chanakya's elicitation UI is not yet implemented. Tools that require server-side human approval are therefore not exposed until elicitation support is added. `/mcp/v1self` still provides the non-elicitation Workspace tools.

### Tool and permission controls

Per-conversation permission modes are available:

- **Ask before actions** - action tools require inline approval.
- **Allow in conversation** - action tools can run for that conversation without repeated approvals.
- **Read-only** - terminal, file-editing, and file-writing tools are disabled.

Available tools include:

- `get_environment` - reports the operating system, architecture, shell, and working directory.
- `list_files` - lists directories with bounded depth and entry count.
- `read_file` - reads numbered line ranges from a file.
- `edit_file` - replaces one exact, unique source string.
- `write_file` - creates a new file or writes a small supported configuration file.
- `terminal` - runs shell commands in the detected PowerShell or POSIX shell.
- `search_web` - searches a configured search endpoint.
- `scrape_web` - extracts readable public web pages into Markdown and can crawl same-domain pages.
- `ask_user` - requests structured clarification from the user.
- `suggest_agent_mode` - Ask mode offers to continue an actionable request in Agent mode with a task-specific explanation and waits for the user's choice.
- `manage_todo` - maintains a bounded conversation checklist; unfinished items are automatically included in future turns and completed or removed items are no longer injected.
- MCP tools from installed STDIO servers, custom SSE servers, and Streamable HTTP servers. MCP tools are Agent-only and require approval according to the conversation's permission policy.

### Document attachments

- Attach up to five files per message.
- Supports Office documents, PDF, CSV, text, Markdown, HTML, EPUB, and TeX files.
- Individual files are limited to 20 MB.
- Extracted text is limited to 40,000 characters per file, with a truncation indicator.

### Conversation experience

- Multiple persistent conversations
- Conversation search
- Per-conversation provider, mode, and permission settings
- Agent stage and step indicators
- Tool input, output, error, and approval timelines
- Reasoning timeline for providers that expose reasoning
- Model and routed-provider metadata
- Markdown and GitHub-flavored Markdown rendering

### Local memory

- Saves facts, preferences, and decisions/experiences in a local SQLite database under Electron's user-data directory.
- Uses SQLite FTS5 keyword search; relevant global and current-project memories are retrieved before each model request, capped at five results.
- Supports global memories and optional project-scoped memories. The current project is detected from a Git working tree; conversations without a detected project use global memories only.
- Records source conversation, confidence, creation time, and last-updated time.
- Agent mode can search, save, update, and delete memories. Memory writes follow the selected action-permission policy; Ask mode can search only.
- Agent instructions support explicit “remember this” requests and lightweight extraction of durable information from meaningful completed work. Exact duplicates are ignored, credentials are rejected, and saves never overwrite existing records.
- Manage, search, edit, delete, or clear memories in **Settings → Memory**. Clearing all memories requires confirmation.

### Skill package storage

- Built-in skill packages are read-only resources under `resources/skills` in packaged builds and `skills/` in development.
- User-installed skill packages are copied intact into Electron's user-data `skills/` directory; installation metadata and enabled state are stored in the versioned `skills-manifest.json`.
- Skill packages are validated from their `SKILL.md` frontmatter and filesystem structure. Scripts are never executed during installation, discovery, or validation.
- Enabled skills are offered to Agent mode. The agent loads relevant instructions through `use_skill`; the Run monitor shows loaded skills and identifies skill scripts called through the terminal. Scripts still follow the conversation's terminal permission policy.
- Built-in skills can be enabled or disabled but cannot be uninstalled.

### Security and execution boundaries

- The renderer is isolated from Node.js and uses a context bridge.
- Main-process IPC verifies that requests come from trusted application windows.
- Navigation to external sites is blocked.
- Custom provider and search endpoints are validated and may be restricted from private network addresses.
- Public-web scraping blocks private and local network destinations.
- Memory database operations remain in the main process; the renderer receives only validated list/search and CRUD IPC operations.
- Generated web and tool output is bounded.
- Terminal commands have a 120-second default timeout and one megabyte output limit.
- Existing source files are limited to 10 MB for `edit_file`; `write_file` is limited to 32 KB and supported configuration/new-file use cases.

## How it works

```text
React renderer
  -> preload/context bridge
  -> Electron main process
  -> Agent service
  -> LangGraph/LangChain mode
  -> AI SDK model provider
  -> streaming events and desktop tools
```

1. The React renderer stores conversation state with Zustand and sends chat requests through IPC.
2. The preload script exposes a validated desktop API to the renderer.
3. The Electron main process loads the selected provider and starts one active generation.
4. Ask mode runs through a read-only LangGraph node. Agent mode runs through an autonomous tool-calling node.
5. The AI SDK streams text, reasoning, tool calls, tool results, and model metadata back through the agent service.
6. Tool executions run in the main process and return bounded, validated output to the model.
7. Approvals and clarification questions pause execution until the user responds or cancels the run.

## Project structure

```text
src/
├── ai/
│   ├── engine.ts                 # Model streaming and mode routing
│   ├── agent-service.ts          # Run lifecycle and event delivery
│   ├── modes/                    # Ask and Agent graph implementations
│   └── tools/                    # Tool schemas and definitions
├── main/
│   ├── main.js                   # Electron application entry point
│   ├── chat-ipc.ts               # Chat IPC and run ownership
│   ├── memory-ipc.ts             # Validated memory management IPC
│   ├── memory-store.ts           # SQLite schema, FTS5, and memory operations
│   ├── provider-ipc.ts           # Provider settings and encrypted storage
│   ├── speech/                   # Reusable speech capability adapters
│   ├── voice/                    # Voice request service and validated IPC
│   ├── terminal-runtime.ts       # Persistent shell process handling
│   ├── file-runtime.ts           # Bounded file operations
│   └── attachment-ipc.ts         # Document selection and text extraction
├── model-manager/
│   └── index.ts                  # Provider SDK model construction
├── stores/
│   └── chat-store.ts             # Persistent renderer chat state
├── shared/
│   ├── chat-contracts.ts          # Chat schemas and event contracts
│   ├── memory-contracts.ts        # Memory schemas and IPC contracts
│   ├── provider-contracts.ts      # Provider schemas
│   ├── voice-contracts.ts         # Voice schemas and IPC contracts
│   └── tools-contracts.ts         # Tool runtime interfaces
├── components/
│   └── VoiceControls.tsx         # Microphone, continuous, and status UI
├── voice/                        # Audio capture, VAD, TTS chunking, controller
├── preload.ts                    # contextBridge desktop API
└── renderer.tsx                  # React application UI
```

## Requirements

- Windows, Linux, or macOS
- Node.js and npm
- Google Chrome or Microsoft Edge for web scraping
- An API key/model for at least one supported provider
- PowerShell or a POSIX shell for terminal tools

For web search, configure a compatible HTTP search endpoint in the application settings.
SQLite databases are stored locally at `app.getPath('userData')/memories.sqlite`. The app uses `better-sqlite3`'s platform-specific stable N-API prebuilds, includes them in the package, and unpacks the native module from ASAR. Forge skips node-gyp rebuilds because the prebuild is compatible with Electron's N-API runtime; packaging does not require installing a native compiler.

## Getting started

1. Install dependencies:

```bash
npm install
```

2. Start the Electron application:

```bash
npm start
```

On the first run, the `prestart` script downloads the Moonshine and Kokoro speech models (about 245 MB total) into `resources/speech/`. Existing files whose checksums match are reused without downloading. The same check runs automatically before `build`, `package`, `make`, and `release`. Run `npm run fetch-models` to prefetch the models manually.

3. Open **Settings** in the app.
4. Add an AI provider, API key, and model name.
5. Optionally add and enable a web search endpoint.
6. Start a new conversation and choose Ask or Agent mode.

### Optional environment configuration

The app loads `.env` from the project directory when running in development. LangSmith tracing is supported through the standard LangSmith environment variables, including:

- `LANGSMITH_TRACING`
- `LANGSMITH_ENDPOINT`
- `LANGSMITH_API_KEY`
- `LANGSMITH_AGENT_ID`
- `LANGSMITH_AGENT_ENVIRONMENT`

Use these values only in your local ignored `.env` file. Do not commit API keys or credentials.

### Google OAuth configuration

Google Sign-In and Google Workspace are disabled until the application owner supplies an OAuth client. Users never enter a Google client ID or secret in the app.

1. Create a Google Cloud project and enable the Gmail, Google Drive, and Google Calendar APIs plus their MCP endpoints.
2. Configure the OAuth consent screen and add the Workspace scopes you intend to request.
3. Create an OAuth client for a desktop application or a web application with `http://127.0.0.1` loopback redirects enabled. The app requests the loopback callback dynamically on a random port at `/oauth2callback`.
4. Set these values in the local `.env` file or in the packaged environment:

```bash
GOOGLE_CLIENT_ID=your-app-owned-client-id
# Optional. PKCE is always used; desktop clients should generally omit this.
GOOGLE_CLIENT_SECRET=your-app-owned-client-secret
```

The OAuth client ID identifies the Chanakya application, not an end user. The main process owns it and never exposes it through the preload bridge, renderer, or model context.

If Google returns an expired or revoked grant, the affected Workspace service is marked as needing reconnection and its tools are removed. No Workspace tools remain available after sign-out.

## Development commands

```bash
npm start          # Run the Electron app in development mode
npm run fetch-models # Prefetch speech models into ignored resources/speech/
npm run typecheck  # Run the TypeScript compiler without emitting files
npm run lint       # Run oxlint and formatting checks
npm run lint:fix   # Apply lint fixes and formatting
npm run test:memory # Test SQLite memory operations and tool permissions
npm run test:speech # Test provider speech capabilities and adapters
npm run test:voice # Test recording, VAD, TTS playback, interruption, and modes
npm run test:mcp    # Test MCP discovery, permissions, storage, and lifecycle
npm run test:google # Test Google OAuth storage and Streamable HTTP transport
npm run package    # Package the app
npm run make       # Build platform installers/packages
npm run release    # Publish a release
```

Electron Forge can generate:

- Windows Squirrel packages
- macOS ZIP packages
- Linux Debian packages
- Linux RPM packages

## Search endpoint contract

The configured search provider receives an HTTP `POST` request with JSON shaped like:

```json
{
  "query": "example query",
  "max_results": 5,
  "topic": "general",
  "include_answer": true
}
```

The endpoint should return:

```json
{
  "query": "example query",
  "answer": "Optional summarized answer",
  "provider": "Optional provider name",
  "engine": "Optional engine name",
  "results": [
    {
      "title": "Result title",
      "url": "https://example.com/",
      "content": "Relevant text",
      "score": 1
    }
  ]
}
```

The app limits search responses to 1 MB and returns at most 10 requested results.

## Known limitations

- Web scraping requires an installed Chrome or Edge browser channel.
- Internet tools are disabled until the Internet toggle and a configured search provider are available.
- Ask mode prevents mutations and shell execution even if the model requests them. When a request needs those capabilities, Ask mode offers Agent mode instead of refusing or asking the user how to proceed.
- Agent mode is intentionally bounded by tool policies, output limits, and cancellation controls.
- Conversation state is stored in the renderer while provider credentials use separate encrypted main-process storage.
- Checklist state is held in memory and does not survive an application restart.
- Memory retrieval currently uses FTS5 keyword matching; semantic embeddings are not enabled.
- Automatic project-specific retrieval requires launching from within a Git working tree. Other conversations use global memories unless a project scope is explicitly provided.
- The SQLite N-API prebuild has been smoke-tested in Electron on Windows. Full macOS/Linux packaging and runtime validation remain outstanding.

## MCP (Model Context Protocol) Integration

Chanakya AI integrates with [MCP](https://modelcontextprotocol.io/) to enable AI models to interact with external servers and tools. MCP servers provide capabilities like data access, file operations, and specialized functionality that can be invoked through the agent.

### MCP Capabilities

MCP servers can expose three types of capabilities:

- **Tools** - Executable functions that the AI can call with structured inputs
- **Resources** - Read-only data sources that can be queried by the AI
- **Prompts** - Reusable prompt templates that can be invoked with arguments

### MCP Server Management

MCP servers are managed through **Settings → MCP marketplace**:

- **Discover** - Browse the official MCP registry to find available servers
- **Install** - Install servers from npm, PyPI, or OCI registries
- **Configure** - Set command, arguments, working directory, and environment variables
- **Connect/Disconnect** - Control server lifecycle
- **Enable/Disable tools** - Control which tools from each server are available

### Built-in MCP Tools

The agent has access to two MCP-related tools:

- `find_mcp_server` - Look up MCP servers by name, keywords, or package identifier
- `install_mcp_server` - Install and connect an MCP server (requires user confirmation)

### MCP Server Configuration

Each MCP server has the following configuration:

| Field              | Description                               |
| ------------------ | ----------------------------------------- |
| `name`             | Human-readable server name                |
| `command`          | Absolute path to the server executable    |
| `args`             | Command-line arguments for the server     |
| `workingDirectory` | Directory where the server process runs   |
| `env`              | Environment variables (encrypted at rest) |
| `enabled`          | Whether the server is active              |

### Security Model

- MCP servers run as separate processes with STDIO transport
- Server configuration is encrypted using Electron's `safeStorage`
- External URLs opened by MCP servers are validated to use HTTPS only
- Third-party server installation requires explicit user acknowledgment
- Tool execution follows the conversation's permission mode (ask, allow, read-only)

### Available MCP Servers

MCP servers can be installed from:

- **npm** - Node.js packages with MCP support
- **PyPI** - Python packages with MCP support
- **OCI** - Container images with MCP support
- **Remote** - HTTP-based MCP servers

### MCP Data Storage

MCP server configurations are persisted in the user data directory:

- `mcp-servers.dat` - Encrypted server configurations and tool enablement state
- `mcp-packages/` - Installed server packages and dependencies

### Development

MCP-related code is located in:

- `src/main/mcp-*.ts` - Main process MCP implementation
- `src/shared/mcp-contracts.ts` - TypeScript schemas and types
- `src/ai/tools/mcp-install.tool.ts` - Agent tools for MCP operations
- `src/components/McpMarketplaceSettings.tsx` - Settings UI

Run MCP tests with:

```bash
npm run test:mcp
```

## License

MIT
