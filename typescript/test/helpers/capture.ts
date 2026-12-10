/** A local HTTP server that records what the package sends (no network beyond 127.0.0.1). */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { type DecodedSpan, decodeTraces } from "./otlp.js";

export interface Captured {
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  raw: Buffer;
  body: Buffer;
}

export interface Capture {
  url: string;
  requests: Captured[];
  status: number;
  spans(): DecodedSpan[];
  /** Every decompressed body as text, to look for content anywhere in what was sent. */
  bodies(): string;
  waitFor(pred: (spans: DecodedSpan[]) => boolean, ms?: number): Promise<DecodedSpan[]>;
  close(): Promise<void>;
}

export async function startCapture(status = 200): Promise<Capture> {
  const requests: Captured[] = [];
  const cap: Partial<Capture> = { requests, status };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      let body = raw;
      try {
        if (req.headers["content-encoding"] === "gzip") body = gunzipSync(raw);
      } catch {
        body = raw;
      }
      requests.push({ path: req.url ?? "", method: req.method ?? "", headers: req.headers, raw, body });
      res.statusCode = (cap as Capture).status;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  cap.url = `http://127.0.0.1:${port}`;
  cap.spans = () => requests.filter((r) => r.path === "/api/otel/v1/traces").flatMap((r) => decodeTraces(r.body));
  cap.bodies = () => requests.map((r) => r.body.toString("latin1")).join("\n");
  cap.waitFor = async (pred, ms = 15000) => {
    const until = Date.now() + ms;
    for (;;) {
      const s = (cap as Capture).spans();
      if (pred(s)) return s;
      if (Date.now() > until) throw new Error(`timed out; have ${s.length} spans: ${s.map((x) => x.name).join(", ")}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  cap.close = () => new Promise<void>((r) => server.close(() => r()));
  return cap as Capture;
}
