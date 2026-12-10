"""docs/what-is-sent.md and the code say the same."""

import os
import re

import pytest

from foxtrail_trail import allowlist

DOC = os.path.join(os.path.dirname(__file__), "..", "..", "docs", "what-is-sent.md")


@pytest.fixture(scope="module")
def doc():
    if not os.path.exists(DOC):
        pytest.skip("docs/what-is-sent.md is not next to the package (installed from an sdist)")
    with open(DOC, encoding="utf-8") as f:
        return f.read()


def _section(text, start, end):
    return text[text.index(start):text.index(end)]


def test_every_allowlisted_attribute_is_listed(doc):
    listed = set(re.findall(r"^- `([^`]+)`$", _section(doc, "### Attributes", "## Resource"), re.MULTILINE))
    assert listed == set(allowlist.SPAN_ATTRIBUTES)


def test_markers_listed(doc):
    para = _section(doc, "## Which spans", "## What each span carries")
    for marker in allowlist.MARKERS:
        assert f"`{marker}`" in para


def test_resource_keys_listed(doc):
    para = _section(doc, "## Resource", "## Commit records")
    for key in allowlist.RESOURCE_ATTRIBUTES:
        if key.startswith("telemetry.sdk."):
            assert "`telemetry.sdk.*`" in para
        else:
            assert f"`{key}`" in para, key


def test_limits_match(doc):
    assert f"{allowlist.MAX_TEXT} characters" in doc
