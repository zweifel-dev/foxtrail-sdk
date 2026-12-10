# Foxtrail agent trail

Send your AI agents' runs to Foxtrail: which agent ran, its steps and tool calls, the model, tokens and cost, whether each step worked, and the commits the run made.

It is OpenTelemetry underneath, with Foxtrail's defaults, so you don't need to know OpenTelemetry. You set two values and add one line, or run your agent through a wrapper command with no code change.

- **Optional.** Foxtrail works from git, pull requests and tickets alone. The trail adds agent runs on top.
- **Never breaks your agent.** No settings, a wrong token, Foxtrail down or an unknown framework version: the agent runs exactly as before. Sending happens in the background and failures are silent unless you set `FOXTRAIL_DEBUG=1`.
- **Prompts and outputs stay on your machine.** Only structural fields are sent: names, models, token counts, ids, times, ok or failed, and commit ids. [What is sent](docs/what-is-sent.md) lists every field.
- **Works next to your other observability.** If your program already sends OpenTelemetry to Datadog, New Relic, Honeycomb, CloudWatch or anywhere else, Foxtrail is added as a second destination. Your existing setup isn't changed.
- **Links runs to commits without setup.** The repository, branch and current commit are read from the working copy (or your CI system), including each commit the agent makes during the run.

## Before you start

In Foxtrail, open **Integrations > Agent telemetry**, switch it on and create a token. You get two values:

```
FOXTRAIL_URL=https://foxtrail.example.com
FOXTRAIL_TOKEN=foxtrail_otel_...
```

Set them as environment variables wherever your agent runs (your shell, the CI job's secrets, the container's environment).

## Python

Python 3.9 or later.

```
pip install foxtrail-agent-trail
```

Add these two lines at the very top of your program, before your agent framework runs anything:

```python
import foxtrail_trail
foxtrail_trail.start()
```

That's all. Run your agent as usual and its runs appear in Foxtrail.

Or, with no code change, run your program through the wrapper:

```
foxtrail-trail run python my_agent.py
```

The wrapper works with anything that starts Python: `foxtrail-trail run uv run my_agent.py`, `foxtrail-trail run pytest`, or a script installed by pip.

### Check the setup

```
foxtrail-trail check
```

It sends one test record and tells you, in plain words, one of:

- **Reached and accepted**: everything is right. It also shows the repository, branch and commit it found.
- **Wrong token (401)**: copy the token again from Integrations > Agent telemetry.
- **Agent telemetry is switched off in Foxtrail (404)**: switch it on under Integrations > Agent telemetry.
- **Not reachable**: check `FOXTRAIL_URL`, and that the machine can reach it (proxy, firewall, VPN).

It exits with a non-zero code when something is wrong, so you can use it in CI.

### Name the agent and step (optional)

```python
foxtrail_trail.start(agent="release-notes", step="docs")
```

or `FOXTRAIL_AGENT=release-notes` and `FOXTRAIL_STEP=docs`, or `foxtrail-trail run --agent release-notes --step docs python my_agent.py`.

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
| LangChain, LangGraph | Nothing more, but `start()` must run before the first agent run. |
| OpenAI Agents SDK | Install with the extra: `pip install "foxtrail-agent-trail[openai-agents]"`. |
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
foxtrail_trail.start()
my_provider.add_span_processor(foxtrail_trail.span_processor())
```

### Short-lived functions

The package sends what is left when the program exits. In a function that is frozen between calls (AWS Lambda, Cloud Functions), send at the end of each call:

```python
foxtrail_trail.flush()
```

### Claude Code and `claude -p`

Run Claude Code through the wrapper and its sessions, and the commits they make, appear in Foxtrail:

```
foxtrail-trail run claude -p "update the changelog"
```

The wrapper switches on Claude Code's telemetry, gives the session an id (unless you pass `--session-id`, `--resume` or `--continue`), and reports the commit and branch whenever they change during the session.

If you can't use the wrapper (Claude Code in a container, a GitHub Actions job, a Kubernetes job), print the settings to add:

```
foxtrail-trail env                          # bash
foxtrail-trail env --format powershell
foxtrail-trail env --format dockerfile
foxtrail-trail env --format github-actions
foxtrail-trail env --format kubernetes
```

The printed lines refer to your token through `FOXTRAIL_TOKEN` (or a secret); they never contain the token itself.

### Troubleshooting

- **Nothing arrives.** Run `foxtrail-trail check` in the same environment. Then run your agent with `FOXTRAIL_DEBUG=1` to see each batch and any error.
- **LangChain runs don't arrive.** `start()` must run before the first agent run; put it at the top of the program, or use `foxtrail-trail run`.
- **`this Python can't import foxtrail_trail`.** `foxtrail-trail run` started a Python that doesn't have the package. Install it in the environment your program runs in.
- **Commits made by a person show up on an agent's run.** The package reads the checkout's current commit. If a person commits in the same checkout while an agent runs, that commit is reported too. Give agents their own checkout or worktree.

<!-- TypeScript section: added with the TypeScript package. -->

## Security

See [SECURITY.md](SECURITY.md) to report a problem.

## License

Apache-2.0. Copyright Zweifel Tech LLC.
