/**
 * OTLP/HTTP protobuf to Foxtrail: gzip, bearer token, nothing else.
 *
 * This uses OpenTelemetry's own span encoder (`@opentelemetry/otlp-transformer`)
 * but posts the body itself instead of using `OTLPTraceExporter`, because
 * that exporter also reads the process's `OTEL_EXPORTER_OTLP_HEADERS`,
 * `..._CERTIFICATE` and `..._CLIENT_KEY` settings. Those belong to the team's
 * own backend (a Honeycomb or New Relic API key, for example) and must never
 * be sent to Foxtrail.
 *
 * Export runs from the batch processor's timer, never in the agent's path.
 * Failures are silent unless FOXTRAIL_DEBUG=1.
 */
import { context } from "@opentelemetry/api";
import { type ExportResult, ExportResultCode, suppressTracing } from "@opentelemetry/core";
import { ProtobufTraceSerializer } from "@opentelemetry/otlp-transformer";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import * as http from "node:http";
import * as https from "node:https";
import { gzip } from "node:zlib";
import { debug } from "./log.js";
import { DISTRO_NAME, VERSION } from "./version.js";

const RETRY_STATUS = new Set([429, 502, 503, 504]);
export const USER_AGENT = `${DISTRO_NAME}/${VERSION} (node)`;

export interface PostResult {
  /** HTTP status, or undefined when there was no answer. */
  status?: number;
  /** Start of the answer's body, or why there was no answer. */
  text: string;
  /** No point trying again (the address is not valid). */
  final?: boolean;
}

export function tracesEndpoint(url: string): string {
  return `${url}/api/otel/v1/traces`;
}

export function encodeSpans(spans: ReadableSpan[]): Uint8Array {
  const body = ProtobufTraceSerializer.serializeRequest(spans);
  if (!body) throw new Error("the span encoder returned nothing");
  return body;
}

function gzipped(body: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => gzip(body, (err, out) => (err ? reject(err) : resolve(out))));
}

/** POST an encoded ExportTraceServiceRequest. Never rejects. */
export function post(endpoint: string, token: string, body: Uint8Array, timeoutMs = 5000): Promise<PostResult> {
  return new Promise<PostResult>((resolve) => {
    let settled = false;
    const done = (r: PostResult) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      done({ text: `not a valid address: ${endpoint}`, final: true });
      return;
    }
    gzipped(body).then(
      (data) => {
        // Our own request must not become a span in the team's tracing.
        context.with(suppressTracing(context.active()), () => {
          try {
            const transport = url.protocol === "http:" ? http : https;
            const req = transport.request(
              url,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/x-protobuf",
                  "Content-Encoding": "gzip",
                  "Content-Length": data.length,
                  Authorization: `Bearer ${token}`,
                  "User-Agent": USER_AGENT,
                },
                timeout: timeoutMs,
              },
              (res) => {
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (c: Buffer) => {
                  if (size < 2000) {
                    chunks.push(c);
                    size += c.length;
                  }
                });
                res.on("end", () => done({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8").slice(0, 500) }));
                res.on("error", (e) => done({ status: res.statusCode, text: e.message }));
              },
            );
            req.on("timeout", () => {
              req.destroy(new Error(`no answer within ${timeoutMs} ms`));
            });
            req.on("error", (e: NodeJS.ErrnoException) => done({ text: e.code ? `${e.code}: ${e.message}` : e.message }));
            req.end(data);
          } catch (e) {
            done({ text: e instanceof Error ? e.message : String(e) });
          }
        });
      },
      (e) => done({ text: `gzip failed: ${e instanceof Error ? e.message : String(e)}` }),
    );
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class FoxtrailExporter implements SpanExporter {
  readonly endpoint: string;
  private readonly token: string;
  private closed = false;
  /** At exit: one try, short timeout, so a down Foxtrail never holds the process. */
  exiting = false;
  private inflight = new Set<Promise<unknown>>();

  constructor(url: string, token: string, private readonly timeoutMs = 5000) {
    this.endpoint = tracesEndpoint(url);
    this.token = token;
  }

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    if (this.closed) {
      resultCallback({ code: ExportResultCode.FAILED });
      return;
    }
    const work = this.send(spans).then(
      (ok) => resultCallback({ code: ok ? ExportResultCode.SUCCESS : ExportResultCode.FAILED }),
      () => resultCallback({ code: ExportResultCode.FAILED }),
    );
    this.inflight.add(work);
    void work.finally(() => this.inflight.delete(work));
  }

  private async send(spans: ReadableSpan[]): Promise<boolean> {
    if (spans.length === 0) return true;
    let body: Uint8Array;
    try {
      body = encodeSpans(spans);
    } catch (e) {
      debug(`could not encode ${spans.length} spans`, e);
      return false;
    }
    let delay = 500;
    for (let attempt = 0; attempt < 3; attempt++) {
      const timeout = this.exiting ? Math.min(this.timeoutMs, 3000) : this.timeoutMs;
      const r = await post(this.endpoint, this.token, body, timeout);
      if (r.status !== undefined && r.status >= 200 && r.status < 300) {
        debug(`sent ${spans.length} spans to ${this.endpoint}`);
        return true;
      }
      debug(`export to ${this.endpoint} failed (${r.status ?? "no answer"}): ${r.text.slice(0, 200)}`);
      const retry = !r.final && (r.status === undefined || RETRY_STATUS.has(r.status));
      if (!retry || this.closed || this.exiting || attempt === 2) break;
      await sleep(delay);
      delay *= 2;
    }
    return false;
  }

  async forceFlush(): Promise<void> {
    await Promise.allSettled([...this.inflight]);
  }

  async shutdown(): Promise<void> {
    this.exiting = true;
    await this.forceFlush();
    this.closed = true;
  }
}
