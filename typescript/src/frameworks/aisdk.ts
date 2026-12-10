/**
 * Vercel AI SDK 7: OpenTelemetry lives in `@ai-sdk/otel`, switched on for
 * every call with `registerTelemetry(new OpenTelemetry())` from `ai`. When
 * both packages are installed and no OpenTelemetry integration is
 * registered yet, the package registers one. Spans then go through the
 * global tracer provider. A call can still opt out with
 * `telemetry: { isEnabled: false }`.
 *
 * Older AI SDK versions (4 to 6) emit `ai.*` spans only with
 * `experimental_telemetry: { isEnabled: true }` on each call; nothing to
 * switch on here.
 */
import { debug } from "../log.js";
import { installed, load } from "../load.js";

type Ctor = abstract new (...args: never[]) => unknown;

export function alreadyRegistered(classes: (Ctor | undefined)[]): boolean {
  const list = (globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: unknown[] }).AI_SDK_TELEMETRY_INTEGRATIONS;
  if (!Array.isArray(list)) return false;
  return list.some((item) => {
    if (!item || typeof item !== "object") return false;
    for (const c of classes) {
      if (typeof c === "function" && item instanceof c) return true;
    }
    const name = (item as { constructor?: { name?: string } }).constructor?.name ?? "";
    return name === "OpenTelemetry" || name === "LegacyOpenTelemetry";
  });
}

export async function switchOnAiSdk(): Promise<boolean> {
  if (!installed("ai") || !installed("@ai-sdk/otel")) return false;
  const ai = await load<{ registerTelemetry?: (...i: unknown[]) => void }>("ai");
  const otel = await load<{ OpenTelemetry?: new () => unknown; LegacyOpenTelemetry?: Ctor }>("@ai-sdk/otel");
  if (typeof ai?.registerTelemetry !== "function" || typeof otel?.OpenTelemetry !== "function") {
    debug("AI SDK: `ai` or `@ai-sdk/otel` did not load, or has no registerTelemetry (AI SDK 6 or older)");
    return false;
  }
  if (alreadyRegistered([otel.OpenTelemetry as unknown as Ctor, otel.LegacyOpenTelemetry])) {
    debug("AI SDK: an OpenTelemetry integration is already registered");
    return true;
  }
  ai.registerTelemetry(new otel.OpenTelemetry());
  debug("AI SDK: registered the @ai-sdk/otel OpenTelemetry integration");
  return true;
}
