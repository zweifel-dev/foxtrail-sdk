# foxtrail-sdk (Python)

Send your AI agents' runs to [Foxtrail](https://foxtrail.tech) with two settings and one line.
Only structural fields leave the machine: prompts, outputs, tool arguments and results, and error messages never do.

```
pip install foxtrail-sdk
```

Set `FOXTRAIL_URL` and `FOXTRAIL_TOKEN` (shown on Foxtrail's Integrations > Agent telemetry page), then start it at the top of your program:

```python
import foxtrail_sdk
foxtrail_sdk.start()
```

Or with no code change: `foxtrail-sdk run python my_agent.py`.

Check the setup: `foxtrail-sdk check`.

Python 3.9 or later. The OpenAI Agents SDK needs the `[openai-agents]` extra, and LangChain may need `[langchain]`; the guide says when.

Documentation is in the [repository](https://github.com/zweifel-dev/foxtrail-sdk): the [guide](https://github.com/zweifel-dev/foxtrail-sdk#python), the [reference](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/reference.md), [what is sent](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/what-is-sent.md), [framework notes](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/frameworks.md), the [changelog](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/CHANGELOG.md) and [security](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/SECURITY.md). Foxtrail's own guide: [Send agent telemetry](https://foxtrail.tech/docs/delivery/agent-telemetry).

Apache-2.0.
