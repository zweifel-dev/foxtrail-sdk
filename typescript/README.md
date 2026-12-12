# foxtrail-sdk (TypeScript)

Send your AI agents' runs to [Foxtrail](https://foxtrail.tech) with two settings and one line.
Only structural fields leave the machine: prompts, outputs, tool arguments and results, and error messages never do.

```
npm install foxtrail-sdk
```

Set `FOXTRAIL_URL` and `FOXTRAIL_TOKEN` (shown on Foxtrail's Integrations > Agent telemetry page), then start it once at the top of your program:

```ts
import { start } from "foxtrail-sdk";

await start();
```

Or with no code change: `node --import foxtrail-sdk/register agent.js`, or `npx foxtrail-sdk run node agent.js`.

For the Claude Agent SDK, import `query` from `foxtrail-sdk/claude` instead of `@anthropic-ai/claude-agent-sdk` so each session's commits are reported too.

Check the setup: `npx foxtrail-sdk check`.

Node.js 18 or later, ESM and CommonJS.

Documentation is in the [repository](https://github.com/zweifel-dev/foxtrail-sdk): the [guide](https://github.com/zweifel-dev/foxtrail-sdk#typescript), the [reference](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/reference.md), [what is sent](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/what-is-sent.md), [framework notes](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/frameworks.md), the [changelog](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/CHANGELOG.md) and [security](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/SECURITY.md). Foxtrail's own guide: [Send agent telemetry](https://foxtrail.tech/docs/delivery/agent-telemetry).

Apache-2.0.
