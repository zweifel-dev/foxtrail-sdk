# Foxtrail SDK

Send your AI agents' runs to Foxtrail: which agent ran, its steps and tool calls, the model, tokens and cost, whether each step worked, and the commits the run made.

It is OpenTelemetry underneath, with Foxtrail's defaults, so you don't need to know OpenTelemetry. You set two values and add one line, or run your agent through a wrapper command with no code change.

[Foxtrail](https://foxtrail.tech) follows each change from ticket to production and shows how many held up, with and without AI tools. This package is the optional piece that tells Foxtrail which agent did a step and what it cost. Whether the step was right still comes from the trail itself (review, CI, reverts, rework, deploys), never from the agent's own report.

- **Optional.** Foxtrail works from git, pull requests and tickets alone. The trail adds agent runs on top.
- **Never breaks your agent.** No settings, a wrong token, Foxtrail down or an unknown framework version: the agent runs exactly as before. Sending happens in the background and failures are silent unless you set `FOXTRAIL_DEBUG=1`.
- **Prompts and outputs stay on your machine.** Only structural fields are sent: names, models, token counts, ids, times, ok or failed, and commit ids. [What is sent](docs/what-is-sent.md) lists every field.
- **Works next to your other observability.** If your program already sends OpenTelemetry to Datadog, New Relic, Honeycomb, CloudWatch or anywhere else, Foxtrail is added as a second destination. Your existing setup isn't changed.
- **Links runs to commits without setup.** The repository, branch and current commit are read from the working copy (or your CI system), including each commit the agent makes during the run.

Contents: [Before you start](#before-you-start) · [Python](#python) · [TypeScript](#typescript) · [Networks, proxies and certificates](#networks-proxies-and-certificates) · [Versions and compatibility](#versions-and-compatibility) · [Getting help](#getting-help)

More pages: [Reference](docs/reference.md) (every function, option, command and exit code) · [What is sent](docs/what-is-sent.md) · [Frameworks](docs/frameworks.md) · [Changelog](CHANGELOG.md) · [Foxtrail's own guide to agent telemetry](https://foxtrail.tech/docs/delivery/agent-telemetry)

## Before you start

You need a running Foxtrail that your agents can reach over HTTPS:

- **Your company runs Foxtrail already.** Ask whoever administers it for the two values below.
- **You want to run it yourself.** The [deploy templates](https://github.com/zweifel-dev/foxtrail-deploy-templates) install it on Amazon EKS or ECS, or on one machine with Docker Compose for a trial. A self-hosted Foxtrail needs a license key; see [Pricing](https://foxtrail.tech/pricing) for the plans and the 30-day trial.
- **You'd rather we host it.** Email support@foxtrail.tech.

The SDK itself needs no license key, and it sends only to your own Foxtrail.

In Foxtrail, open **Integrations > Agent telemetry**, switch it on and create a token. You get two values:

```
FOXTRAIL_URL=https://foxtrail.example.com
FOXTRAIL_TOKEN=foxtrail_otel_...
```

Set them as environment variables wherever your agent runs (your shell, the CI job's secrets, the container's environment).

## Python

Python 3.9 or later.

```
pip install foxtrail-sdk
```

Add these two lines at the very top of your program, before your agent framework runs anything:

```python
import foxtrail_sdk
foxtrail_sdk.start()
```

That's all. Run your agent as usual and its runs appear in Foxtrail.

Or, with no code change, run your program through the wrapper:

```
foxtrail-sdk run python my_agent.py
```

The wrapper works with anything that starts Python: `foxtrail-sdk run uv run my_agent.py`, `foxtrail-sdk run pytest`, or a script installed by pip.

### Check the setup

```
foxtrail-sdk check
```

It sends one test record and tells you, in plain words, one of:

- **Reached and accepted**: everything is right. It also shows the repository, branch and commit it found.
- **Wrong token (401)**: copy the token again from Integrations > Agent telemetry.
- **Agent telemetry is switched off in Foxtrail (404)**: switch it on under Integrations > Agent telemetry.
- **Not reachable**: check `FOXTRAIL_URL`, and that the machine can reach it (proxy, firewall, VPN).

It exits with a non-zero code when something is wrong, so you can use it in CI.

### Name the agent and step (optional)

```python
foxtrail_sdk.start(agent="release-notes", step="docs")
```

or `FOXTRAIL_AGENT=release-notes` and `FOXTRAIL_STEP=docs`, or `foxtrail-sdk run --agent release-notes --step docs python my_agent.py`.

### Settings

Arguments to `start()` win over environment variables.

| Argument | Environment variable | What it does |
| --- | --- | --- |
| `url` | `FOXTRAIL_URL` | Your Foxtrail address. Required. |
| `token` | `FOXTRAIL_TOKEN` | The token from Integrations > Agent telemetry. Required. |
| `agent` | `FOXTRAIL_AGENT` | The agent's name. |
| `step` | `FOXTRAIL_STEP` | The step this program is in a larger workflow. |
| `repo_path` | `FOXTRAIL_REPO_PATH` | The repository the agent works in, when it isn't the folder the program starts in. |
| `autonomous` | | `True` (the default) for an agent that runs on its own; `False` for an assistant a person drives. |
| | `FOXTRAIL_DISABLED` | `1` to send nothing, without removing the code. |
| | `FOXTRAIL_DEBUG` | `1` to print what is sent and any failure to standard error. |
| | `FOXTRAIL_CLAUDE_TOOL_DETAILS` | `1` to have Claude Code report each commit id exactly (see [What is sent](docs/what-is-sent.md#claude-codes-own-telemetry)). |

Without `FOXTRAIL_URL` and `FOXTRAIL_TOKEN`, `start()` prints one warning and does nothing else. `start()` never raises an error, and calling it twice does nothing the second time.

### Frameworks

| Framework | What you do |
| --- | --- |
| Claude Agent SDK | Nothing more. |
| Strands Agents (also on AgentCore) | Nothing more. |
| LangChain, LangGraph | `start()` must run before the first agent run. If your LangSmith lacks its OpenTelemetry parts, install with the extra: `pip install "foxtrail-sdk[langchain]"`. |
| OpenAI Agents SDK | Install with the extra: `pip install "foxtrail-sdk[openai-agents]"`. |
| Microsoft Agent Framework | Nothing more. |
| Google ADK | Nothing more. |
| Pydantic AI | Nothing more. |
| Anything that emits OpenTelemetry GenAI, OpenInference or OpenLLMetry spans | Nothing more. |

[Frameworks](docs/frameworks.md) says what the package switches on for each one, and the [examples](examples/python) show each in a few lines.

### If you already use OpenTelemetry

You don't need to change anything. The package finds your tracer provider (from ADOT on Bedrock AgentCore, LangSmith, Datadog, New Relic, Honeycomb, or your own code) and adds Foxtrail to it. Your exporters, sampling and `OTEL_*` settings stay as they are, and they keep receiving everything they received before.

If your program sets up its tracer provider after `start()`, that works too: your provider takes over and Foxtrail joins it.

If your program uses a tracer provider that isn't the OpenTelemetry SDK's, add Foxtrail's processor yourself, after `start()`:

```python
foxtrail_sdk.start()
my_provider.add_span_processor(foxtrail_sdk.span_processor())
```

### Short-lived functions

The package sends what is left when the program exits. In a function that is frozen between calls (AWS Lambda, Cloud Functions), send at the end of each call:

```python
foxtrail_sdk.flush()
```

### Claude Code and `claude -p`

Run Claude Code through the wrapper and its sessions, and the commits they make, appear in Foxtrail:

```
foxtrail-sdk run claude -p "update the changelog"
```

The wrapper switches on Claude Code's telemetry, gives the session an id (unless you pass `--session-id`, `--resume` or `--continue`), and reports the commit and branch whenever they change during the session.

If you can't use the wrapper (Claude Code in a container, a GitHub Actions job, a Kubernetes job), print the settings to add:

```
foxtrail-sdk env                          # bash
foxtrail-sdk env --format powershell
foxtrail-sdk env --format dockerfile
foxtrail-sdk env --format github-actions
foxtrail-sdk env --format kubernetes
```

The printed lines refer to your token through `FOXTRAIL_TOKEN` (or a secret); they never contain the token itself.

### Troubleshooting

- **Nothing arrives.** Run `foxtrail-sdk check` in the same environment. Then run your agent with `FOXTRAIL_DEBUG=1` to see each batch and any error.
- **LangChain runs don't arrive.** `start()` must run before the first agent run; put it at the top of the program, or use `foxtrail-sdk run`.
- **`this Python can't import foxtrail_sdk`.** `foxtrail-sdk run` started a Python that doesn't have the package. Install it in the environment your program runs in.
- **Commits made by a person show up on an agent's run.** The package reads the checkout's current commit. If a person commits in the same checkout while an agent runs, that commit is reported too. Give agents their own checkout or worktree.

## TypeScript

Node.js 18 or later.

```
npm install foxtrail-sdk
```

Start it once, at the top of your program:

```ts
import { start } from "foxtrail-sdk";

await start();
```

That's all. Run your agent as usual and its runs appear in Foxtrail. In CommonJS, `require("foxtrail-sdk").start()` works the same way; awaiting it is optional.

Or, with no code change, load it when Node starts:

```
node --import foxtrail-sdk/register agent.js
```

(`node --require foxtrail-sdk/register agent.js` on Node versions before 18.19 and 20.6.) Or run your program through the wrapper:

```
npx foxtrail-sdk run node agent.js
```

The wrapper works with `node`, `npx`, `npm`, `pnpm`, `yarn`, `tsx` and `ts-node`, for example `foxtrail-sdk run npm start`. It installs the same `foxtrail-sdk` command as the Python package, so `check`, `env` and `run claude` work the same way (see [Check the setup](#check-the-setup) and [Claude Code and `claude -p`](#claude-code-and-claude--p)).

### Name the agent and step (optional)

```ts
await start({ agent: "release-notes", step: "docs" });
```

or `FOXTRAIL_AGENT=release-notes` and `FOXTRAIL_STEP=docs`. The npm package's `foxtrail-sdk run` doesn't take `--agent` and `--step`; set the variables instead.

### Settings

Options to `start()` win over environment variables. They are the same as for Python, with `repoPath` for `FOXTRAIL_REPO_PATH`, plus `serviceName` (the service name shown in Foxtrail, otherwise `OTEL_SERVICE_NAME`, the agent's name or the script's name), `disabled` and `debug`.

Without `FOXTRAIL_URL` and `FOXTRAIL_TOKEN`, `start()` prints one warning and does nothing else. `start()` never throws or rejects, and calling it again only updates `agent`, `step` and `autonomous`.

### Frameworks

| Framework | What you do |
| --- | --- |
| Claude Agent SDK | Import `query` from `foxtrail-sdk/claude` instead of `@anthropic-ai/claude-agent-sdk` (see below). |
| Strands Agents (also on AgentCore) | Nothing more. |
| Vercel AI SDK 7 | Install `@ai-sdk/otel`. `start()` registers it, so every call is traced. |
| Vercel AI SDK 4 to 6 | Add `experimental_telemetry: { isEnabled: true }` to each `generateText` or `streamText` call. |
| LangChain, LangGraph | Install `@arizeai/openinference-instrumentation-langchain`. `start()` switches it on; call it before the first agent run. |
| OpenAI Agents SDK | Install `@arizeai/openinference-instrumentation-openai-agents`. `start()` adds it next to OpenAI's own tracing. |
| Mastra | Add the OpenTelemetry bridge to your Mastra config: `observability: new Observability({ configs: { default: { serviceName: "orders", bridge: new OtelBridge() } } })`. |
| Anything that emits OpenTelemetry GenAI, OpenInference or OpenLLMetry spans | Nothing more. |

[Frameworks](docs/frameworks.md#typescript) says what the package switches on for each one, and the [examples](examples/typescript) show each in a few lines.

### If you already use OpenTelemetry

Your exporters, sampling and `OTEL_*` settings stay as they are, and they keep receiving everything they received before.

OpenTelemetry JS 2.x and 3.x (and tracers built on them, such as ADOT and Datadog's) don't let a package join a tracer provider after it is built. Add Foxtrail's processor to the list where you build yours:

```ts
import { foxtrailSpanProcessor } from "foxtrail-sdk";

const provider = new NodeTracerProvider({
  spanProcessors: [yourProcessor, foxtrailSpanProcessor()],
});
```

`foxtrailSpanProcessor()` takes the same options as `start()`. With OpenTelemetry JS 1.x, `start()` alone adds Foxtrail to your provider.

If the register entry or the wrapper loads before your own setup, your provider, context manager and propagator still take over as usual.

### Exiting and short-lived functions

The package sends what is left when the program ends on its own, or on `SIGTERM` or `SIGINT`. `process.exit()` stops Node at once, so send first:

```ts
import { shutdown } from "foxtrail-sdk";

await shutdown();
process.exit(0);
```

In a function that is frozen between calls (AWS Lambda, Cloud Functions), call `await flush()` at the end of each call.

### Claude Agent SDK

```ts
import { query } from "foxtrail-sdk/claude";
```

It is the SDK's own `query()`, and everything else in the SDK is re-exported unchanged. It also switches on Claude Code's telemetry for the session (in `options.env` when you pass one; your values win) and reports the commits the session makes in `options.cwd`.

### Troubleshooting

- **Nothing arrives.** Run `npx foxtrail-sdk check` in the same environment. Then run your agent with `FOXTRAIL_DEBUG=1` to see each batch and any error.
- **Your program builds its own tracer provider and nothing arrives.** Add `foxtrailSpanProcessor()` to it, as above. With `FOXTRAIL_DEBUG=1` the package says when this is needed.
- **The last runs are missing after `process.exit()`.** Call `await shutdown()` before it.
- **npm prints `ERESOLVE overriding peer dependency` with OpenTelemetry JS 3.x.** The package keeps its own copy of the OpenTelemetry 2.x SDK it uses, and works with `@opentelemetry/api` 1.10. The warning is harmless.

## Networks, proxies and certificates

The package sends HTTPS requests from the machine the agent runs on to `FOXTRAIL_URL`, so that machine must reach your Foxtrail. A self-hosted Foxtrail behind an internal load balancer is reachable only from inside your network: run agents there, or through your VPN.

- **Python** sends with `requests`, so it follows `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. For a company certificate authority, set `REQUESTS_CA_BUNDLE` to a PEM file that holds it.
- **TypeScript** sends with Node's own `https` module. Node uses `HTTPS_PROXY` and `NO_PROXY` only when you also set `NODE_USE_ENV_PROXY=1` (Node 22.21 or later, or 24.5 or later). Older Node versions can't send through a proxy. For a company certificate authority, set `NODE_EXTRA_CA_CERTS` to a PEM file that holds it, or `NODE_USE_SYSTEM_CA=1` to trust the system's store.
- **Claude Code**, run through `foxtrail-sdk run claude` or the Claude Agent SDK, sends its own log events, and follows the proxy and certificate settings Claude Code documents.

`foxtrail-sdk check` uses the same settings as the package, so run it with the same environment to test them.

## Versions and compatibility

- Python 3.9 or later.
- Node.js 18 or later, ESM and CommonJS.
- Each release is tested on Linux and Windows.
- OpenTelemetry: Python SDK 1.25 or later; OpenTelemetry JS 1.x, 2.x and 3.x (see [If you already use OpenTelemetry](#if-you-already-use-opentelemetry-1)).
- The framework versions each release was checked against are in [Frameworks](docs/frameworks.md).

The Python and npm packages share one version number and are released together. While the version starts with `0.`, a minor release (0.1 to 0.2) may change a setting or a function; the [Changelog](CHANGELOG.md) says what changed and what to do. Patch releases (0.1.0 to 0.1.1) only fix things. Pin a minor version if you need to control when you upgrade, for example `foxtrail-sdk~=0.1.0` or `"foxtrail-sdk": "~0.1.0"`.

The SDK and Foxtrail are versioned separately. If a release ever needs a newer Foxtrail, the Changelog says so.

## Getting help

- **A question or a problem:** open an issue in this repository. Say which package and version you use, which framework, what `foxtrail-sdk check` printed, and what you expected. Leave out tokens and anything secret.
- **A security problem:** don't open an issue; see [SECURITY.md](SECURITY.md).
- **Foxtrail itself** (the server, plans, hosting): [foxtrail.tech](https://foxtrail.tech) and support@foxtrail.tech.

## License

Apache-2.0. Copyright Zweifel Tech LLC. The license covers this SDK. Foxtrail, the product it sends to, has its own terms.
