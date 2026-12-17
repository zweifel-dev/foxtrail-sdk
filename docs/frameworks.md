# Frameworks

What each agent framework sends on its own, what the package switches on for it, and what you need to do. Every row was checked against the framework's real release with a scripted model (versions in the table).

In every case the package sends only the fields in [What is sent](what-is-sent.md), whatever the framework records.

## Python

| Framework (version checked) | What it emits | What the package does | What you do | Example |
| --- | --- | --- | --- | --- |
| Claude Agent SDK (0.2.191) | Log events from the Claude Code process it starts, off until switched on | Switches Claude Code's telemetry on for that process and points it at Foxtrail; watches the session's checkout and sends a `foxtrail.refs` record when its commit or branch changes and when each turn ends | Nothing | [claude_agent_sdk_example.py](../examples/python/claude_agent_sdk_example.py) |
| Strands Agents (1.69), also on Bedrock AgentCore | GenAI spans (`invoke_agent`, `chat`, `execute_tool`) through the global tracer provider | Nothing framework-specific: providing the tracer provider is enough. On AgentCore it joins ADOT's provider | Nothing | [strands_example.py](../examples/python/strands_example.py) |
| CrewAI 1.15.52 with OpenInference CrewAI 1.1.34 | Named roles and tools, provider spans for model usage | Supplies the tracer provider | Use the default CrewAI instrumentor and one instrumentor per model provider. Leave event listener mode off. | [CrewAI workflow](https://docs.foxtrail.tech/delivery/agent-telemetry#crewai) |
| LangChain 1.x, LangGraph 1.x (LangSmith 0.18) | Spans through LangSmith's OpenTelemetry mode, when switched on | LangSmith not set up: switches on OpenTelemetry-only mode (`LANGSMITH_TRACING`, `LANGSMITH_OTEL_ENABLED`, `LANGSMITH_OTEL_ONLY`), so nothing goes to LangSmith. LangSmith tracing already on: adds only `LANGSMITH_OTEL_ENABLED`, so runs go to both. Tracing switched off on purpose: left off | [Label the workflow](https://docs.foxtrail.tech/delivery/agent-telemetry#langgraph). Call `start()` before the first agent run (LangSmith takes over the tracer provider on its first run otherwise) | [langgraph_example.py](../examples/python/langgraph_example.py) |
| OpenAI Agents SDK (0.27) | Its own traces, to OpenAI | Turns on the OpenInference bridge next to OpenAI's own tracing, so the OpenAI dashboard keeps working. Never uses the SDK's switches that turn tracing off. Skipped if the OpenTelemetry contrib bridge is already on | Install with the extra: `pip install "foxtrail-sdk[openai-agents]"` | [openai_agents_example.py](../examples/python/openai_agents_example.py) |
| Microsoft Agent Framework (1.27) | GenAI spans, on by default | Nothing framework-specific | Nothing (unless you set `ENABLE_INSTRUMENTATION=false`, which the package respects) | [agent_framework_example.py](../examples/python/agent_framework_example.py) |
| Google ADK (2.16) | GenAI spans, always on | Nothing framework-specific | Nothing | [google_adk_example.py](../examples/python/google_adk_example.py) |
| Pydantic AI (2.80) | GenAI spans when instrumented | Calls `Agent.instrument_all()` when your program imports Pydantic AI, unless you have set up instrumentation yourself (for example with Logfire) | Nothing | [pydantic_ai_example.py](../examples/python/pydantic_ai_example.py) |
| Anything following the OpenTelemetry GenAI, OpenInference or OpenLLMetry conventions | Their spans | Provides the tracer provider | Nothing | |
| A program that already sends OpenTelemetry elsewhere | | Adds Foxtrail to your tracer provider; your exporters and settings stay as they are | Nothing | [existing_provider_example.py](../examples/python/existing_provider_example.py) |

Notes from the checks:

- **Cost.** Only Pydantic AI (when it can price the model) and Claude Code report cost. For the others Foxtrail shows tokens.
- **Failed tools.** Every framework marks a failed tool call as failed. Microsoft Agent Framework and ADK also name the error's class; for the others the package takes the class name from the recorded exception (never the message). The OpenAI Agents SDK records no exception, so its failed tools show as failed with no class name.
- **Tokens.** Strands, Microsoft Agent Framework and Pydantic AI repeat the run's token totals on the agent span. Foxtrail counts tokens on model calls only, so nothing is counted twice.
- **The framework is imported but not used.** The OpenAI Agents and Pydantic AI switches run when your program imports the framework, so `start()` never imports a framework your program doesn't use.

## TypeScript

| Framework (version checked) | What it emits | What the package does | What you do | Example |
| --- | --- | --- | --- | --- |
| Claude Agent SDK (0.3.341) | Log events from the Claude Code process it starts, off until switched on | `query` from `foxtrail-sdk/claude` is the SDK's own `query()`. It switches Claude Code's telemetry on for that process (in `options.env` when you pass one; your values win), watches the session's checkout and sends a `foxtrail.refs` record when its commit or branch changes and when the session ends. Every other method (`interrupt()`, `setModel()`, ...) is the SDK's | Import `query` from `foxtrail-sdk/claude` | [claude-agent-sdk.ts](../examples/typescript/claude-agent-sdk.ts) |
| Strands Agents (1.28.0), also on Bedrock AgentCore | GenAI spans (`invoke_agent`, `chat`, `execute_tool`) through the global tracer provider | Nothing framework-specific: providing the tracer provider is enough | Nothing | [strands.ts](../examples/typescript/strands.ts) |
| Vercel AI SDK 7 (`ai` 7.1.4, `@ai-sdk/otel` 1.0.195) | Nothing until an OpenTelemetry integration is registered | Registers `@ai-sdk/otel`'s integration once, unless one is registered already, so every `generateText` and `streamText` call is traced. A call with `telemetry: { isEnabled: false }` stays untraced | Install `@ai-sdk/otel` | [ai-sdk.ts](../examples/typescript/ai-sdk.ts) |
| Vercel AI SDK 4 to 6 | Spans for calls with `experimental_telemetry: { isEnabled: true }` | Provides the tracer provider | Add `experimental_telemetry: { isEnabled: true }` to each call | |
| LangChain.js, LangGraph.js (`@langchain/langgraph` 1.7.8, OpenInference LangChain 4.2.6) | Nothing in OpenTelemetry on their own | Switches on the OpenInference LangChain instrumentation, unless it is on already | Install `@arizeai/openinference-instrumentation-langchain`; call `start()` before the first agent run | [langgraph.ts](../examples/typescript/langgraph.ts) |
| OpenAI Agents SDK (`@openai/agents` 0.23.2, OpenInference 0.4.4) | Its own traces, to OpenAI | Adds the OpenInference bridge as an extra trace processor, so the OpenAI dashboard keeps working. Skipped if it is on already | Install `@arizeai/openinference-instrumentation-openai-agents` | [openai-agents.ts](../examples/typescript/openai-agents.ts) |
| OpenAI Agents SDK with the OpenTelemetry contrib instrumentation (`@opentelemetry/instrumentation-openai-agents` 0.3.1) | GenAI spans for agents and tools, with no model or token fields | Nothing framework-specific. It needs OpenTelemetry JS 3.x, so add `foxtrailSpanProcessor()` to your provider | Add `foxtrailSpanProcessor()` | |
| Mastra (`@mastra/core` 1.89.0, `@mastra/otel-bridge` 1.6.5) | GenAI spans, only through its OpenTelemetry bridge | Provides the tracer provider the bridge uses | Add `bridge: new OtelBridge()` to the `observability` block of your Mastra config | [mastra.ts](../examples/typescript/mastra.ts) |
| Anything following the OpenTelemetry GenAI, OpenInference or OpenLLMetry conventions | Their spans | Provides the tracer provider | Nothing | |
| A program on OpenTelemetry JS 1.x | | Adds Foxtrail to your tracer provider; your exporters and settings stay as they are | Nothing | |
| A program on OpenTelemetry JS 2.x or 3.x (also ADOT, Datadog) | | Can't join a provider that is already built | Add `foxtrailSpanProcessor()` to the `spanProcessors` of your provider | [existing-provider.ts](../examples/typescript/existing-provider.ts) |

Notes from the checks:

- **Failed tools.** Every framework marks a failed tool call as failed. For Strands, the AI SDK and Mastra the package takes the error's class name from the recorded exception (never the message). OpenInference (LangChain and OpenAI Agents) records no exception type, so those failed tools show as failed with no class name.
- **Tokens.** Strands and the AI SDK repeat the run's token totals on the agent span. Foxtrail counts tokens on model calls only, so nothing is counted twice. The OpenTelemetry contrib OpenAI Agents instrumentation records no tokens or model; use the OpenInference bridge for those.
- **The framework is installed but not used.** The switches load a framework only when it is installed in your project, and do nothing when it isn't.
- **Load order.** All the frameworks checked look their tracer up through the global OpenTelemetry API, so `start()` can run after your imports. The OpenTelemetry contrib OpenAI Agents instrumentation is the exception: it must be enabled before `@openai/agents` is loaded.
