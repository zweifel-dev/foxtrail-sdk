/**
 * The `query()` wrapper behind `foxtrail-agent-trail/claude`.
 *
 * - Calls the real `query()` with the same arguments.
 * - The CLI child's environment: the SDK copies `process.env` when the
 *   caller gives no `options.env` (start() set the contract variables
 *   there); when the caller gives `options.env`, which replaces the
 *   environment, the contract variables are merged into a copy of it. The
 *   caller's own values always win.
 * - Returns a Proxy over the real Query: async iteration is observed (each
 *   message carries `session_id`), every other method (`interrupt`,
 *   `setModel`, ...) is the real one, bound to the real object.
 * - Sends `foxtrail.refs` records when the checkout's head or branch moves
 *   during a session and when it ends (the `result` message, or the end of
 *   iteration).
 */
import { applyClaudeEnv, claudeEnvChanges } from "./claude-env.js";
import { type Core, startCore, state } from "./core.js";
import { debug } from "./log.js";
import { reader } from "./vcs.js";

type AnyQuery = (params: any) => any;

function safe(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    debug("Claude message not observed", e);
  }
}

/** Wrap a Query so iteration is observed and everything else is the real object's. */
export function observe<Q extends object>(q: Q, onMessage: (m: unknown) => void, onEnd: () => void): Q {
  let it: AsyncIterator<unknown> | undefined;
  const iter = (): AsyncIterator<unknown> => {
    if (!it) it = (q as unknown as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    return it;
  };
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    safe(onEnd);
  };
  const wrapped = {
    async next(...args: [] | [unknown]) {
      let r: IteratorResult<unknown>;
      try {
        r = await iter().next(...args);
      } catch (e) {
        finish();
        throw e;
      }
      if (r.done) finish();
      else safe(() => onMessage(r.value));
      return r;
    },
    async return(value?: unknown) {
      try {
        const i = iter();
        return i.return ? await i.return(value) : { done: true as const, value };
      } finally {
        finish();
      }
    },
    async throw(error?: unknown) {
      try {
        const i = iter();
        if (i.throw) return await i.throw(error);
        throw error;
      } finally {
        finish();
      }
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return new Proxy(q, {
    get(target, prop) {
      if (prop === Symbol.asyncIterator) return () => wrapped;
      if (prop === "next" || prop === "return" || prop === "throw") return wrapped[prop];
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** Session ids seen on a query's messages, and refs records for them. */
export function sessionTracker(core: Core, path: string | undefined) {
  const seen = new Set<string>();
  const done = new Set<string>();
  return {
    message(m: unknown) {
      if (!m || typeof m !== "object") return;
      const sid = (m as { session_id?: unknown }).session_id;
      if (typeof sid !== "string" || !sid) return;
      if (!seen.has(sid)) {
        seen.add(sid);
        core.watcher.begin(sid, path);
      } else {
        core.watcher.moved(sid);
      }
      if ((m as { type?: unknown }).type === "result" && !done.has(sid)) {
        done.add(sid);
        core.watcher.ended(sid);
      }
    },
    end() {
      for (const sid of seen) {
        if (!done.has(sid)) {
          done.add(sid);
          core.watcher.ended(sid);
        }
      }
    },
    sessions: seen,
  };
}

/** A drop-in `query` that reports to Foxtrail around the real one. */
export function wrapQuery<F extends AnyQuery>(realQuery: F): F {
  const query = function query(params: Parameters<F>[0]) {
    let args = params;
    let core: Core | undefined;
    let path: string | undefined;
    try {
      void startCore();
      core = state().core;
      if (core) {
        const options = params && typeof params === "object" ? (params as { options?: Record<string, unknown> }).options : undefined;
        const cwd = typeof options?.cwd === "string" ? options.cwd : undefined;
        path = core.settings.repoPath ? undefined : cwd;
        const refs = (path ? reader(path) : core.reader).refs();
        const env = options?.env;
        if (env && typeof env === "object") {
          const changes = claudeEnvChanges(core.settings, refs, env as Record<string, string | undefined>);
          if (Object.keys(changes).length) {
            args = { ...(params as object), options: { ...options, env: { ...(env as object), ...changes } } } as typeof params;
          }
        } else {
          applyClaudeEnv(process.env, core.settings, refs);
        }
      }
    } catch (e) {
      debug("Claude query: environment not set", e);
      args = params;
    }
    const q = realQuery(args);
    if (!core || !q || typeof q !== "object") return q;
    try {
      const tracker = sessionTracker(core, path);
      return observe(q, (m) => tracker.message(m), () => tracker.end());
    } catch (e) {
      debug("Claude query: not observed", e);
      return q;
    }
  };
  return query as unknown as F;
}
