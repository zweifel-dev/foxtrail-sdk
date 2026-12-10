# foxtrail-agent-trail (Python)

Send your AI agents' runs to [Foxtrail](https://github.com/) with two settings and one line.
Only structural fields leave the machine: prompts, outputs, tool arguments and results, and error messages never do.

```
pip install foxtrail-agent-trail
```

```python
import foxtrail_trail
foxtrail_trail.start()   # reads FOXTRAIL_URL and FOXTRAIL_TOKEN
```

Or with no code change: `foxtrail-trail run python my_agent.py`.

Check the setup: `foxtrail-trail check`.

Full documentation, the list of what is sent and the framework notes are in the repository's README and `docs/` folder.
