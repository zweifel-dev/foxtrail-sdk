import { describe, expect, it } from "vitest";
import { applyClaudeEnv, claudeEnvChanges, extendResourceAttributes, parseResourceAttributes } from "../src/claude-env.js";
import { resolveSettings } from "../src/settings.js";

const settings = resolveSettings({ url: "https://foxtrail.example.com", token: "tok", agent: "release notes", step: "docs" }, {});
const refs = { repositoryUrl: "https://github.com/acme/orders", branch: "feature/a,b", head: "a".repeat(40) };

describe("Claude Code CLI environment", () => {
  it("sets the contract variables", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
    const set = applyClaudeEnv(env, settings, refs);
    expect(env).toMatchObject({
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: "http/protobuf",
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://foxtrail.example.com/api/otel/v1/logs",
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer tok",
      OTEL_METRICS_EXPORTER: "none",
      PATH: "/usr/bin",
    });
    expect(env.OTEL_LOG_TOOL_DETAILS).toBeUndefined();
    expect(set).toContain("OTEL_RESOURCE_ATTRIBUTES");
    const attrs = parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES);
    expect(Object.fromEntries(attrs)).toEqual({
      "foxtrail.autonomous": "true",
      "foxtrail.agent": "release notes",
      "foxtrail.step": "docs",
      "vcs.repository.url.full": "https://github.com/acme/orders",
      "vcs.ref.head.name": "feature/a,b",
    });
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toContain("feature%2Fa%2Cb");
    expect(env.OTEL_RESOURCE_ATTRIBUTES).not.toContain("a".repeat(40));
  });

  it("only sets what is unset, and extends the team's resource attributes", () => {
    const env: Record<string, string | undefined> = {
      CLAUDE_CODE_ENABLE_TELEMETRY: "0",
      OTEL_METRICS_EXPORTER: "otlp",
      OTEL_RESOURCE_ATTRIBUTES: "team=billing,foxtrail.agent=theirs",
    };
    applyClaudeEnv(env, settings, refs);
    expect(env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe("0");
    expect(env.OTEL_METRICS_EXPORTER).toBe("otlp");
    expect(env.OTEL_LOGS_EXPORTER).toBe("otlp");
    const attrs = parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES);
    expect(attrs.get("team")).toBe("billing");
    expect(attrs.get("foxtrail.agent")).toBe("theirs");
    expect(attrs.get("foxtrail.step")).toBe("docs");
  });

  it("leaves the logs settings alone when the team sends Claude Code logs elsewhere", () => {
    for (const env of [
      { OTEL_LOGS_EXPORTER: "console" },
      { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://otlp.vendor.example.com/v1/logs" },
      { OTEL_EXPORTER_OTLP_HEADERS: "x-api-key=vendor-secret" },
    ]) {
      const changes = claudeEnvChanges(settings, refs, env);
      expect(changes.OTEL_EXPORTER_OTLP_LOGS_HEADERS).toBeUndefined();
      expect(changes.CLAUDE_CODE_ENABLE_TELEMETRY).toBeUndefined();
      expect(changes.OTEL_RESOURCE_ATTRIBUTES).toBeDefined();
    }
    // already ours (a second start, or a child of a wrapped process): fine
    const ours = claudeEnvChanges(settings, refs, { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://foxtrail.example.com/api/otel/v1/logs" });
    expect(ours.CLAUDE_CODE_ENABLE_TELEMETRY).toBe("1");
  });

  it("switches tool details on only when asked", () => {
    const s = resolveSettings({ url: "https://foxtrail.example.com", token: "tok" }, { FOXTRAIL_CLAUDE_TOOL_DETAILS: "1" });
    expect(claudeEnvChanges(s, {}, {}).OTEL_LOG_TOOL_DETAILS).toBe("1");
  });

  it("does nothing without address and token", () => {
    expect(claudeEnvChanges(resolveSettings({}, {}), refs, {})).toEqual({});
  });

  it("extends resource attributes without duplicating keys", () => {
    expect(extendResourceAttributes("a=1,", [["a", "2"], ["b", "x y"]])).toBe("a=1,b=x%20y");
    expect(extendResourceAttributes(undefined, [["b", "1"]])).toBe("b=1");
  });
});
