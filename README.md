# Foxtrail SDK

Send your AI agents' runs to Foxtrail: which agent ran, its steps and tool calls, the model, tokens and cost, whether each step worked, and the commits the run made.

It is OpenTelemetry underneath, with Foxtrail's defaults, so you don't need to know OpenTelemetry. You set two values and add one line, or run your agent through a wrapper command with no code change.

[Foxtrail](https://foxtrail.tech) follows each change from ticket to production and shows how many held up, with and without AI tools. This package is the optional piece that tells Foxtrail which agent did a step and what it cost. Whether the step was right still comes from the trail itself (review, CI, reverts, rework, deploys), never from the agent's own report.

- **Optional.** Foxtrail works from git, pull requests and tickets alone. The trail adds agent runs on top.
- **Never breaks your agent.** No settings, a wrong token, Foxtrail down or an unknown framework version: the agent runs exactly as before. Sending happens in the background and failures are silent unless you set `FOXTRAIL_DEBUG=1`.
- **Prompts and outputs stay on your machine.** Only structural fields are sent: names, models, token counts, ids, times, ok or failed, and commit ids. [What is sent](docs/what-is-sent.md) lists every field.
- **Works next to your other observability.** If your program already sends OpenTelemetry to Datadog, New Relic, Honeycomb, CloudWatch or anywhere else, Foxtrail is added as a second destination. Your existing setup isn't changed.
- **Links runs to commits without setup.** The repository, branch and current commit are read from the working copy (or your CI system), including each commit the agent makes during the run.

**Documentation: [foxtrail.tech/docs/developers](https://foxtrail.tech/docs/developers/overview)**

| Guide | |
| --- | --- |
| [Python](https://foxtrail.tech/docs/developers/sdk-python) | Install, start, the wrapper command, frameworks, existing OpenTelemetry, short-lived functions, troubleshooting |
| [TypeScript](https://foxtrail.tech/docs/developers/sdk-typescript) | The same for Node.js, plus the Claude Agent SDK import |
| [Claude Code and `claude -p`](https://foxtrail.tech/docs/developers/claude-code) | Running Claude Code through the SDK, or printing the settings for CI and containers |
| [Frameworks](https://foxtrail.tech/docs/developers/frameworks) | What each framework sends, what the SDK switches on, versions checked |
| [SDK reference](https://foxtrail.tech/docs/developers/sdk-reference) | Every function, option, environment variable, command and exit code |
| [What the SDK sends](https://foxtrail.tech/docs/developers/what-is-sent) | Every field that leaves your machine, and what never does |
| [Versions, networks and support](https://foxtrail.tech/docs/developers/versions-and-support) | Supported runtimes, releases, proxies and certificates, getting help |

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


## Python quick start

Python 3.9 or later.

```
pip install foxtrail-sdk
```

Add these two lines at the very top of your program, before your agent framework runs anything:

```python
import foxtrail_sdk
foxtrail_sdk.start()
```

Or, with no code change: `foxtrail-sdk run python my_agent.py`. The OpenAI Agents SDK needs `pip install "foxtrail-sdk[openai-agents]"`; see [Frameworks](https://foxtrail.tech/docs/developers/frameworks#python) for the others.

## TypeScript quick start

Node.js 18 or later, ESM or CommonJS.

```
npm install foxtrail-sdk
```

```ts
import { start } from "foxtrail-sdk";

await start();
```

Or, with no code change: `node --import foxtrail-sdk/register agent.js`, or `npx foxtrail-sdk run node agent.js`. For the Claude Agent SDK, import `query` from `foxtrail-sdk/claude`.

## Claude Code

```
foxtrail-sdk run claude -p "update the changelog"
```

`foxtrail-sdk env --format github-actions` (or `bash`, `powershell`, `dockerfile`, `kubernetes`) prints the settings for places where you can't wrap the command.

## Check the setup

```
foxtrail-sdk check
```

It sends one test record and says whether Foxtrail accepted it, the token was wrong (401), agent telemetry is switched off (404), or Foxtrail wasn't reachable. It exits non-zero when something is wrong, so you can run it in CI. Set `FOXTRAIL_DEBUG=1` to see each batch your agent sends.

## In this repository

- `python/` and `typescript/`: the two packages, with their tests.
- `examples/`: each framework in a few lines.
- [docs/what-is-sent.md](docs/what-is-sent.md) and [docs/frameworks.md](docs/frameworks.md): the field list and framework notes. The tests check the field list against the code.
- [CHANGELOG.md](CHANGELOG.md): each release, and what to do when upgrading.
- [docs/releasing.md](docs/releasing.md): how a release is made.

## Getting help

- **A question or a problem:** open an issue in this repository. Say which package and version you use, which framework, what `foxtrail-sdk check` printed, and what you expected. Leave out tokens and anything secret.
- **A security problem:** don't open an issue; see [SECURITY.md](SECURITY.md).
- **Foxtrail itself** (the server, plans, hosting): [foxtrail.tech](https://foxtrail.tech) and support@foxtrail.tech.

## License

Apache-2.0. Copyright Zweifel Tech LLC. The license covers this SDK. Foxtrail, the product it sends to, has its own terms.
