# Reference

Every function, option, environment variable and command in the Foxtrail SDK, for Python and TypeScript. The [README](../README.md) shows how to use them; this page lists them.

Nothing in the SDK raises an error or rejects a promise into your program. When something goes wrong, the SDK stops sending and your agent carries on. Set `FOXTRAIL_DEBUG=1` to see why.

## Environment variables

Both packages read the same variables. Arguments and options passed in code win over them.

| Variable | What it does |
| --- | --- |
| `FOXTRAIL_URL` | Your Foxtrail address, for example `https://foxtrail.example.com`. Required. Spans go to `{FOXTRAIL_URL}/api/otel/v1/traces`. |
| `FOXTRAIL_TOKEN` | An ingestion token from Integrations > Agent telemetry in Foxtrail. Required. |
| `FOXTRAIL_AGENT` | The agent's name, as Foxtrail shows it. |
| `FOXTRAIL_STEP` | The step this program is in a larger workflow, such as `docs` or `review`. |
| `FOXTRAIL_REPO_PATH` | The working copy the agent changes, when it isn't the folder the program starts in. |
| `FOXTRAIL_DISABLED` | `1` to send nothing, without removing the code. |
| `FOXTRAIL_DEBUG` | `1` to print what is sent, and any failure, to standard error. |
| `FOXTRAIL_CLAUDE_TOOL_DETAILS` | `1` to have Claude Code report each commit id exactly. See [What is sent](what-is-sent.md#claude-codes-own-telemetry) for what that also turns on. |
| `OTEL_SERVICE_NAME` | Read, not required: the service name Foxtrail shows. Without it, the agent's name, else the script's name. |

Without both `FOXTRAIL_URL` and `FOXTRAIL_TOKEN`, the SDK prints one warning and sends nothing.

The SDK never reads `OTEL_EXPORTER_OTLP_*` settings, so keys you set for another backend never reach Foxtrail.

## Python (`foxtrail_sdk`)

### `start(agent=None, step=None, autonomous=True, url=None, token=None, repo_path=None) -> bool`

Starts sending this process's agent runs. Call it at the top of the program, before the first agent run.

| Argument | Environment variable | Meaning |
| --- | --- | --- |
| `agent` | `FOXTRAIL_AGENT` | The agent's name. |
| `step` | `FOXTRAIL_STEP` | The step's name. |
| `autonomous` | | `True` for an agent that runs on its own, `False` for an assistant a person drives. |
| `url` | `FOXTRAIL_URL` | Your Foxtrail address. |
| `token` | `FOXTRAIL_TOKEN` | The ingestion token. |
| `repo_path` | `FOXTRAIL_REPO_PATH` | The working copy the agent changes. |

Returns `True` when runs are being sent, `False` when they aren't (settings missing, `FOXTRAIL_DISABLED=1`, or a failure; `FOXTRAIL_DEBUG=1` says which). Once it is sending, calling it again does nothing and returns `True`.

### `flush(timeout_millis=10000) -> bool`

Sends what is queued now and waits up to `timeout_millis`. Use it at the end of each call in a function that is frozen between calls, such as AWS Lambda. Returns whether everything was sent in time.

### `shutdown() -> None`

Sends what is queued and stops. It runs by itself when the program exits; call it yourself only when you stop the process in a way that skips exit handlers.

### `span_processor() -> FoxtrailSpanProcessor | None`

After `start()`, Foxtrail's span processor, for a tracer provider the SDK couldn't join (one that isn't the OpenTelemetry SDK's):

```python
foxtrail_sdk.start()
my_provider.add_span_processor(foxtrail_sdk.span_processor())
```

Returns `None` when `start()` isn't sending.

### `__version__`

The package version, for example `"0.1.0"`.

### Extras

| Install | Adds |
| --- | --- |
| `pip install "foxtrail-sdk[openai-agents]"` | The OpenInference instrumentation for the OpenAI Agents SDK. Needed for that framework. |
| `pip install "foxtrail-sdk[langchain]"` | LangSmith with its OpenTelemetry parts, for LangChain and LangGraph. |
| `pip install "foxtrail-sdk[all]"` | Both. |

## TypeScript (`foxtrail-sdk`)

### `start(options?: StartOptions): Promise<void>`

Starts sending this process's agent runs. Call it once, at the top of the program. Awaiting it is optional. Calling it again only updates `agent`, `step` and `autonomous`.

`StartOptions`:

| Option | Environment variable | Meaning |
| --- | --- | --- |
| `agent` | `FOXTRAIL_AGENT` | The agent's name. |
| `step` | `FOXTRAIL_STEP` | The step's name. |
| `autonomous` | | `true` (default) for an agent that runs on its own, `false` for an assistant a person drives. |
| `url` | `FOXTRAIL_URL` | Your Foxtrail address. |
| `token` | `FOXTRAIL_TOKEN` | The ingestion token. |
| `repoPath` | `FOXTRAIL_REPO_PATH` | The working copy the agent changes. |
| `serviceName` | `OTEL_SERVICE_NAME` | The service name Foxtrail shows. Default: `OTEL_SERVICE_NAME`, else the agent's name, else the script's name. |
| `disabled` | `FOXTRAIL_DISABLED` | Send nothing. |
| `debug` | `FOXTRAIL_DEBUG` | Print what is sent, and any failure, to standard error. |

### `flush(): Promise<void>`

Sends what is queued now. Use it at the end of each call in a function that is frozen between calls.

### `shutdown(): Promise<void>`

Sends what is queued and stops. It runs by itself when the program ends on its own or on `SIGTERM` or `SIGINT`. Call it before `process.exit()`, which stops Node at once.

### `foxtrailSpanProcessor(options?: StartOptions): SpanProcessor`

Foxtrail's span processor, for a tracer provider you build yourself. OpenTelemetry JS 2.x and 3.x providers can't be joined after they are built, so add it to the list:

```ts
const provider = new NodeTracerProvider({
  spanProcessors: [yourProcessor, foxtrailSpanProcessor()],
});
```

Takes the same options as `start()`. Without settings it returns a processor that does nothing.

### `VERSION`

The package version, for example `"0.1.0"`.

### Entry points

| Import | What it is |
| --- | --- |
| `foxtrail-sdk` | The functions above, and the types `StartOptions` and `Refs`. ESM and CommonJS. |
| `foxtrail-sdk/register` | Starts the SDK when Node loads it: `node --import foxtrail-sdk/register app.js` (or `--require` on Node before 18.19 and 20.6). |
| `foxtrail-sdk/claude` | The Claude Agent SDK's own `query()`, with Claude Code's telemetry switched on and commits reported. Everything else in `@anthropic-ai/claude-agent-sdk` is re-exported unchanged. |

## The `foxtrail-sdk` command

Both packages install a `foxtrail-sdk` command. They behave the same way, with the differences noted.

### `foxtrail-sdk run <command> [args...]`

Runs a command with Foxtrail switched on, and returns the command's own exit code.

- A Python program (Python package) or a Node program (npm package) starts the SDK at startup, as if `start()` were the first line.
- `claude` gets Claude Code's telemetry settings and a session id (unless you pass `--session-id`, `--resume` or `--continue`), and the commits and branch changes made during the session are reported.
- Any other command gets Claude Code's telemetry settings in its environment, so a Claude Code it starts is reported.

Without `FOXTRAIL_URL` and `FOXTRAIL_TOKEN` it prints a warning and runs the command anyway. Put `--` before a command that starts with `-`.

| Option | Python | npm | Meaning |
| --- | --- | --- | --- |
| `--agent NAME` | yes | no, set `FOXTRAIL_AGENT` | The agent's name. |
| `--step NAME` | yes | no, set `FOXTRAIL_STEP` | The step's name. |

The npm package's `run` recognizes `node`, `npx`, `npm`, `pnpm`, `yarn`, `tsx` and `ts-node`.

### `foxtrail-sdk check [--url URL] [--token TOKEN]`

Sends one test record and says what Foxtrail answered: reached and accepted (with the repository, branch and commit found), wrong token (401), agent telemetry switched off (404), or not reachable. `--url` and `--token` win over the environment.

### `foxtrail-sdk env [--format FORMAT]`

Prints the environment lines that switch on Claude Code's telemetry and point it at Foxtrail, for places where you can't use `run`. The lines refer to the token through `FOXTRAIL_TOKEN` or a secret, never the token itself.

`FORMAT` is `bash` (default), `powershell`, `dockerfile`, `github-actions` or `kubernetes`.

| Option | Python | npm | Meaning |
| --- | --- | --- | --- |
| `--autonomous`, `--assistant` | yes | no | Mark the sessions as an agent that runs on its own, or as an assistant a person drives. |
| `--url`, `--token`, `--agent`, `--step` | no, set the variables | yes | Win over the environment. |

Without `FOXTRAIL_URL`, the Python command prints the lines with a placeholder address and a warning; the npm command stops with exit code 2.

### `foxtrail-sdk --version`

Prints the version.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Done. For `check`: reached and accepted. |
| `1` | For `check`: anything other than reached and accepted. |
| `2` | The command line was wrong, such as `run` with no command or an unknown format. For the Python package's `check`, also: `FOXTRAIL_URL` or `FOXTRAIL_TOKEN` isn't set (the npm package answers `1`). |
| `126` | `run`: the command was found but couldn't be started (Python package). |
| `127` | `run`: the command wasn't found. |
| `128 + n` | `run`: the command was ended by signal `n`. |
| anything else | `run`: the command's own exit code. |
