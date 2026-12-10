"""Run inside Foxtrail's own virtualenv: decode captured OTLP bodies with
Foxtrail's intake and print what it keeps, as JSON. Usage:
    <foxtrail venv python> foxtrail_batch.py <body files...>"""
import json
import sys

from foxtrail.telemetry import ingest, otlp

b = ingest.Batch()
for path in sys.argv[1:]:
    with open(path, "rb") as f:
        ingest.batch(otlp.decode("traces", f.read(), otlp.PROTOBUF), b)
out = {"accepted": b.accepted, "rejected": b.rejected, "runs": []}
for ident, run in b.runs.items():
    calls = b.calls.get(ident, [])
    out["runs"].append({
        "harness": run.harness, "agent": run.agent, "autonomous": run.autonomous,
        "repository": run.repository,
        "models": [[c.model, c.input_tokens, c.output_tokens] for c in calls if c.kind == "model"],
        "tools": [[c.tool, c.ok] for c in calls if c.kind == "tool"],
        "refs": sorted({k for (k, _v) in b.refs.get(ident, {})}),
    })
print(json.dumps(out))
