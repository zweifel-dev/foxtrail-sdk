from foxtrail_trail.settings import Settings, base_url, truthy


def test_reads_environment():
    env = {
        "FOXTRAIL_URL": "https://foxtrail.example.com/",
        "FOXTRAIL_TOKEN": " foxtrail_otel_abc ",
        "FOXTRAIL_AGENT": "release-notes",
        "FOXTRAIL_STEP": "docs",
        "FOXTRAIL_REPO_PATH": "/work/orders",
        "FOXTRAIL_DEBUG": "1",
        "FOXTRAIL_CLAUDE_TOOL_DETAILS": "true",
    }
    s = Settings.load(environ=env)
    assert s.url == "https://foxtrail.example.com"
    assert s.token == "foxtrail_otel_abc"
    assert (s.agent, s.step, s.repo_path) == ("release-notes", "docs", "/work/orders")
    assert s.debug and s.claude_tool_details and not s.disabled
    assert s.autonomous is True
    assert s.active
    assert s.traces_endpoint == "https://foxtrail.example.com/api/otel/v1/traces"
    assert s.logs_endpoint == "https://foxtrail.example.com/api/otel/v1/logs"


def test_arguments_win_over_environment():
    env = {"FOXTRAIL_URL": "https://a.example.com", "FOXTRAIL_TOKEN": "t1", "FOXTRAIL_AGENT": "a1"}
    s = Settings.load(agent="orders-bot", step="triage", autonomous=False, url="https://b.example.com",
                      token="t2", repo_path="/x", environ=env)
    assert (s.url, s.token, s.agent, s.step, s.repo_path) == ("https://b.example.com", "t2", "orders-bot", "triage", "/x")
    assert s.autonomous is False


def test_empty_arguments_fall_back_to_environment():
    s = Settings.load(url="", token="  ", environ={"FOXTRAIL_URL": "https://a.example.com", "FOXTRAIL_TOKEN": "t"})
    assert s.url == "https://a.example.com" and s.token == "t"


def test_missing_and_disabled():
    assert not Settings.load(environ={}).configured
    assert not Settings.load(environ={"FOXTRAIL_URL": "https://a.example.com"}).configured
    s = Settings.load(environ={"FOXTRAIL_URL": "https://a.example.com", "FOXTRAIL_TOKEN": "t", "FOXTRAIL_DISABLED": "yes"})
    assert s.configured and s.disabled and not s.active


def test_pasted_otlp_paths_are_trimmed():
    for pasted in (
        "https://foxtrail.example.com/api/otel",
        "https://foxtrail.example.com/api/otel/",
        "https://foxtrail.example.com/api/otel/v1",
        "https://foxtrail.example.com/api/otel/v1/traces",
        "https://foxtrail.example.com/api/otel/v1/logs",
    ):
        assert base_url(pasted) == "https://foxtrail.example.com"
    assert base_url("https://example.com/foxtrail/") == "https://example.com/foxtrail"
    assert base_url("") is None and base_url(None) is None


def test_truthy():
    assert all(truthy(v) for v in ("1", "true", "TRUE", "yes", "on", " On "))
    assert not any(truthy(v) for v in ("", "0", "false", "no", None, "off"))
