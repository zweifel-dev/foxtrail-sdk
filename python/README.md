# foxtrail-sdk (Python)

Send your AI agents' runs to Foxtrail with two settings and one line.
Only structural fields leave the machine: prompts, outputs, tool arguments and results, and error messages never do.

```
pip install foxtrail-sdk
```

```python
import foxtrail_sdk
foxtrail_sdk.start()   # reads FOXTRAIL_URL and FOXTRAIL_TOKEN
```

Or with no code change: `foxtrail-sdk run python my_agent.py`.

Check the setup: `foxtrail-sdk check`.

Full documentation is in the [repository](https://github.com/zweifel-dev/foxtrail-sdk): [what is sent](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/what-is-sent.md), [framework notes](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/docs/frameworks.md) and [security](https://github.com/zweifel-dev/foxtrail-sdk/blob/main/SECURITY.md).
