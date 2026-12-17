# Changelog

One entry per release. The Python package on PyPI and the TypeScript package on npm are both called `foxtrail-sdk`, share one version number and are released together. Each entry says what changed and anything you need to do when upgrading.

## 0.2.0 (2026-12-17)

- Python and TypeScript now replace OpenInference and LangSmith span titles with `framework.span` on the copy sent to Foxtrail. Framework titles can contain task descriptions. Other exporters retain their original spans.
- Both packages forward numeric `gen_ai.usage.total_tokens` and `llm.token_count.total`. Foxtrail uses matching totals to avoid counting LangSmith and OpenInference cache reads and writes twice.
- In Node.js, call `await start()` before the first agent run so that instrumentation captures the full trace.
- For [CrewAI](https://docs.foxtrail.tech/delivery/agent-telemetry#crewai) and [LangGraph](https://docs.foxtrail.tech/delivery/agent-telemetry#langgraph), set `foxtrail.framework` to `crewai` or `langgraph` before tracing starts. Use stable agent and tool attributes for names. Keep prompts and customer data out of all labels.

Existing applications can upgrade without changing the SDK API. Install the corresponding Foxtrail update to see framework activity, resolved handoffs and corrected cache totals.

## 0.1.0 (2026-12-11)

First release.

- `pip install foxtrail-sdk` and `npm install foxtrail-sdk`. Set `FOXTRAIL_URL` and `FOXTRAIL_TOKEN`, then add one line (`foxtrail_sdk.start()` or `start()`), or run your agent through `foxtrail-sdk run <command>`.
- Switches on each framework's own telemetry: Claude Agent SDK and Claude Code, OpenAI Agents SDK, LangChain and LangGraph (through LangSmith), Strands Agents, Microsoft Agent Framework, Google ADK, Pydantic AI, Vercel AI SDK and Mastra, and anything that emits OpenTelemetry GenAI, OpenInference or OpenLLMetry spans. [Frameworks](docs/frameworks.md) lists the versions checked.
- Sends only an allowlist of fields. Prompts, outputs, tool arguments and results, and error messages stay on your machine. [What is sent](docs/what-is-sent.md) lists every field.
- Stamps each run with its repository, branch and commit, including commits made during the run.
- Joins a tracer provider you already have (Datadog, New Relic, ADOT and others) as a second destination, without reading that backend's keys.
- `foxtrail-sdk check` tests the connection, and `foxtrail-sdk env` prints the settings for Claude Code in a shell, PowerShell, a Dockerfile, GitHub Actions or Kubernetes.
- Tested on Linux and Windows.
