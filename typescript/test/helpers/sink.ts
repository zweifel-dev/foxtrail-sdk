import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-base";

/** A batch-processor stand-in that keeps what it is handed. */
export class Sink implements SpanProcessor {
  spans: ReadableSpan[] = [];
  onStart(): void {}
  onEnd(span: ReadableSpan): void {
    this.spans.push(span);
  }
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
