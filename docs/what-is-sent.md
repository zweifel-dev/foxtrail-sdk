# What the Foxtrail SDK sends

The package sends Foxtrail the shape of each agent run: which agent ran, which steps and tools it used, which model it called, how many tokens that took, whether each step worked, and which commits the run worked on. It never sends what the agent read or wrote.

This page lists every field. A test in each package checks that this list and the code match.

## Where it goes

Everything goes to the Foxtrail address in `FOXTRAIL_URL`, with the token in `FOXTRAIL_TOKEN`, and nowhere else:

- Spans: `{FOXTRAIL_URL}/api/otel/v1/traces`
- Claude Code's own log events (only when Claude Code is used): `{FOXTRAIL_URL}/api/otel/v1/logs`

Requests use OTLP over HTTP (protobuf, gzip) with the header `Authorization: Bearer {FOXTRAIL_TOKEN}`. Spans are sent in batches every 5 seconds and once more when the program exits.

The package never reads your other OpenTelemetry settings (`OTEL_EXPORTER_OTLP_HEADERS`, certificates and the like), so an API key you set for another backend is never sent to Foxtrail.

## Which spans

Only spans from agent frameworks are sent: spans that carry one of `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.tool.name`, `openinference.span.kind`, `langsmith.span.kind`, `ai.operationId`, `mastra.span.type`, or a `foxtrail.*` attribute. Other spans in the same program, such as web requests or database queries, are not sent at all.

## What each span carries

- Its name (at most 200 characters), kind, trace id, span id, parent span id, start and end time. For spans marked with `openinference.span.kind` or `langsmith.span.kind`, Foxtrail receives the fixed name `framework.span` because framework titles can include customer requests. Other exporters still see the original title.
- Whether it failed (the status code only, never the status message).
- `vcs.ref.head.revision` and `vcs.ref.head.name`: the commit and branch checked out when the span ended, so commits the agent makes during a run are reported.
- `error.type` for a failed span: the error's class name (for example `RuntimeError`), taken from the recorded exception when the framework didn't set it. Never the error message.
- The attributes below, and nothing else. Text values are cut to 200 characters.

### Attributes

OpenTelemetry GenAI conventions (Strands, Microsoft Agent Framework, Google ADK, Pydantic AI, LangSmith):

- `gen_ai.operation.name`
- `gen_ai.agent.name`
- `gen_ai.agent.id`
- `gen_ai.workflow.name`
- `gen_ai.request.model`
- `gen_ai.response.model`
- `gen_ai.provider.name`
- `gen_ai.system`
- `gen_ai.usage.input_tokens`
- `gen_ai.usage.output_tokens`
- `gen_ai.usage.total_tokens`
- `gen_ai.usage.prompt_tokens`
- `gen_ai.usage.completion_tokens`
- `gen_ai.usage.cache_read.input_tokens`
- `gen_ai.usage.cache_creation.input_tokens`
- `gen_ai.usage.reasoning.output_tokens`
- `gen_ai.tool.name`
- `gen_ai.tool.call.id`
- `gen_ai.tool.type`
- `gen_ai.tool.status`
- `error.type`
- `operation.cost`

OpenInference (Arize and Phoenix; the OpenAI Agents SDK bridge):

- `openinference.span.kind`
- `llm.model_name`
- `llm.system`
- `llm.provider`
- `llm.token_count.prompt`
- `llm.token_count.completion`
- `llm.token_count.total`
- `llm.token_count.prompt_details.cache_read`
- `llm.token_count.prompt_details.cache_write`
- `llm.token_count.completion_details.reasoning`
- `tool.name`
- `agent.name`
- `graph.node.id`

LangSmith (LangChain, LangGraph):

- `langsmith.span.kind`
- `langsmith.metadata.lc_agent_name`
- `langsmith.metadata.ls_model_name`
- `langsmith.metadata.ls_provider`

LangSmith keeps cache token counts inside a JSON field (`langsmith.metadata.usage_metadata`). The package reads the two counts from it into `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.cache_creation.input_tokens` and drops the field.

The SDK forwards `gen_ai.usage.total_tokens` and `llm.token_count.total` only as nonnegative integers. For LangSmith and OpenInference model calls, when the total equals input plus output, Foxtrail counts cached input once.

Vercel AI SDK:

- `ai.operationId`
- `ai.telemetry.functionId`
- `ai.model.id`
- `ai.model.provider`
- `ai.response.model`
- `ai.usage.inputTokens`
- `ai.usage.outputTokens`
- `ai.usage.promptTokens`
- `ai.usage.completionTokens`
- `ai.usage.cachedInputTokens`
- `ai.toolCall.name`
- `ai.toolCall.id`

Mastra:

- `mastra.span.type`

And any attribute whose name starts with `vcs.` or `foxtrail.`.

## Resource (who sent it)

Each batch names its sender with:

- `service.name`: your own (from `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` or your tracer provider), else the agent name, else the script name.
- `telemetry.distro.name` (`foxtrail-sdk`) and `telemetry.distro.version`.
- `foxtrail.autonomous`: `true` unless you start the package with `autonomous=False` (an assistant a person drives).
- `foxtrail.agent` and `foxtrail.step`, when you set them.
- `vcs.repository.url.full`: the `origin` remote of the working copy, with any user name, password or token removed. Local folder paths are not sent.
- `vcs.ref.head.name`: the branch when the program started.

When the package joins a tracer provider you already have, it also keeps these from your resource: `service.namespace`, `service.version`, `deployment.environment`, `deployment.environment.name` and `telemetry.sdk.*`. Host, process, container, cloud and user details from your resource are not sent. Your own backends keep receiving your resource unchanged.

## Commit records for Claude Code

For Claude Code sessions (through the Claude Agent SDK, or `foxtrail-sdk run claude`), the package sends a small record named `foxtrail.refs` when the checkout's commit or branch changes during the session, and once when the session ends. It carries only:

- `foxtrail.harness` (`claude_code`)
- `session.id` (Claude Code's session id)
- `vcs.ref.head.revision`, `vcs.ref.head.name` and `vcs.repository.url.full`

These records go to Foxtrail only, never to your other backends.

## Claude Code's own telemetry

Claude Code sends its own log events when its telemetry is switched on. The package switches it on for Claude Code processes it starts (only the settings you haven't set yourself), and points the log events at Foxtrail. Claude Code's events carry the session id, model, token counts, cost and tool names. Prompts are not included unless you set `OTEL_LOG_USER_PROMPTS=1` yourself, and Foxtrail does not keep them either way.

Tool details stay off unless you set `FOXTRAIL_CLAUDE_TOOL_DETAILS=1`. With it on, Claude Code reports the commit id each `git commit` made, exactly, but its events then also carry tool inputs (such as shell commands). Foxtrail's intake keeps only the commit id and branch and drops the rest.

If you already send Claude Code's log events somewhere else (`OTEL_LOGS_EXPORTER` or `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` set), the package leaves them alone. It also leaves them alone when `OTEL_EXPORTER_OTLP_HEADERS` is set, because Claude Code would add those headers, which usually hold another backend's key, to its requests to Foxtrail.

## Never sent

- Prompts, model outputs, messages and system instructions
- Tool arguments and tool results
- Tool descriptions and schemas
- File contents
- Error messages and stack traces (only the error's class name)
- Span events and links
- Status messages
- Session, conversation and thread ids from frameworks (`session.id` is sent only on `foxtrail.refs` records, for Claude Code)
- User ids, email addresses, host names, process command lines
- Environment variables
- Any attribute a framework adds that isn't listed above

This holds even when a framework is set to record content for another backend: the other backend still gets it, Foxtrail doesn't.

## See it for yourself

Set `FOXTRAIL_DEBUG=1` to have the package report each batch it sends, and any failure, on standard error. To see exactly what is sent, point `FOXTRAIL_URL` at a local OpenTelemetry collector with the debug exporter, or run the package's tests: they decode every request body and check it against this list.
