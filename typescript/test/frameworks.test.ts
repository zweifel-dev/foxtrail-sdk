import { afterEach, describe, expect, it } from "vitest";
import { alreadyRegistered } from "../src/frameworks/aisdk.js";
import { switchOnFrameworks } from "../src/frameworks/index.js";
import { installed, load } from "../src/load.js";
import { tempDir } from "./helpers/fixtures.js";

const g = globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: unknown[] };

afterEach(() => {
  delete g.AI_SDK_TELEMETRY_INTEGRATIONS;
});

describe("framework switches", () => {
  it("AI SDK: sees an OpenTelemetry integration the app registered", () => {
    class OpenTelemetry {}
    class Other {}
    expect(alreadyRegistered([OpenTelemetry])).toBe(false);
    g.AI_SDK_TELEMETRY_INTEGRATIONS = [new Other()];
    expect(alreadyRegistered([OpenTelemetry])).toBe(false);
    g.AI_SDK_TELEMETRY_INTEGRATIONS.push(new OpenTelemetry());
    expect(alreadyRegistered([undefined])).toBe(true);
    const Minified = class {};
    g.AI_SDK_TELEMETRY_INTEGRATIONS = [new Minified()];
    expect(alreadyRegistered([Minified])).toBe(true);
  });

  it("does nothing (and loads nothing) when no framework is installed here", async () => {
    expect(installed("@ai-sdk/otel")).toBe(false);
    expect(installed("@opentelemetry/api")).toBe(true);
    expect(installed("@opentelemetry/api", [tempDir()])).toBe(false);
    await expect(switchOnFrameworks()).resolves.toEqual([]);
  });

  it("load() gives undefined for a missing module", async () => {
    await expect(load("definitely-not-installed-acme")).resolves.toBeUndefined();
    const api = await load<{ trace?: unknown }>("@opentelemetry/api");
    expect(api?.trace).toBeDefined();
  });
});
