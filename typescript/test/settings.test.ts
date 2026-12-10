import { describe, expect, it } from "vitest";
import { envFlag, normalizeUrl, resolveSettings } from "../src/settings.js";

describe("settings", () => {
  it("reads the environment", () => {
    const s = resolveSettings({}, {
      FOXTRAIL_URL: " https://foxtrail.example.com/ ",
      FOXTRAIL_TOKEN: "tok",
      FOXTRAIL_AGENT: "release-notes",
      FOXTRAIL_STEP: "docs",
      FOXTRAIL_REPO_PATH: "/work/orders",
      FOXTRAIL_DEBUG: "1",
      FOXTRAIL_CLAUDE_TOOL_DETAILS: "true",
    }, ["node", "/app/agent.js"]);
    expect(s).toMatchObject({
      url: "https://foxtrail.example.com",
      token: "tok",
      agent: "release-notes",
      step: "docs",
      repoPath: "/work/orders",
      autonomous: true,
      disabled: false,
      debug: true,
      claudeToolDetails: true,
      serviceName: "release-notes",
    });
  });

  it("lets arguments win over the environment", () => {
    const s = resolveSettings(
      { url: "https://other.example.com", token: "arg", agent: "a", step: "s", autonomous: false, repoPath: "/r", debug: false, disabled: true },
      { FOXTRAIL_URL: "https://foxtrail.example.com", FOXTRAIL_TOKEN: "env", FOXTRAIL_AGENT: "b", FOXTRAIL_DEBUG: "1" },
    );
    expect(s).toMatchObject({ url: "https://other.example.com", token: "arg", agent: "a", step: "s", autonomous: false, repoPath: "/r", debug: false, disabled: true });
  });

  it("treats blank values as unset", () => {
    const s = resolveSettings({ url: "  ", agent: "" }, { FOXTRAIL_URL: "https://foxtrail.example.com", FOXTRAIL_AGENT: " " });
    expect(s.url).toBe("https://foxtrail.example.com");
    expect(s.agent).toBeUndefined();
    expect(s.token).toBeUndefined();
  });

  it("strips a pasted OTLP path from the address", () => {
    expect(normalizeUrl("https://foxtrail.example.com/api/otel/v1/traces")).toBe("https://foxtrail.example.com");
    expect(normalizeUrl("https://foxtrail.example.com/api/otel/v1/logs/")).toBe("https://foxtrail.example.com");
    expect(normalizeUrl("https://foxtrail.example.com/api/otel")).toBe("https://foxtrail.example.com");
    expect(normalizeUrl("https://example.com/foxtrail//")).toBe("https://example.com/foxtrail");
  });

  it("parses switches", () => {
    for (const v of ["1", "true", "YES", "on"]) expect(envFlag(v)).toBe(true);
    for (const v of ["0", "false", "no", "off"]) expect(envFlag(v)).toBe(false);
    expect(envFlag("maybe")).toBeUndefined();
    expect(resolveSettings({}, { FOXTRAIL_DISABLED: "1" }).disabled).toBe(true);
  });

  it("picks the service name: team's, then agent, then script", () => {
    expect(resolveSettings({}, { OTEL_SERVICE_NAME: "orders-api", FOXTRAIL_AGENT: "a" }).serviceName).toBe("orders-api");
    expect(resolveSettings({}, { OTEL_RESOURCE_ATTRIBUTES: "deployment.environment=prod,service.name=orders%20svc" }).serviceName).toBe("orders svc");
    expect(resolveSettings({}, { FOXTRAIL_AGENT: "triage" }).serviceName).toBe("triage");
    expect(resolveSettings({}, {}, ["node", "/srv/agents/nightly-report.mjs"]).serviceName).toBe("nightly-report");
    expect(resolveSettings({}, {}, ["node"]).serviceName).toBe("node");
  });

  it("never throws on odd input", () => {
    expect(() => resolveSettings(null as never, {})).not.toThrow();
    expect(() => resolveSettings({ url: 42 as never, agent: {} as never }, {})).not.toThrow();
  });
});
