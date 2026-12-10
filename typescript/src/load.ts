/**
 * Optional modules: is a package installed, and load it if so.
 *
 * Framework support is always optional. Nothing here throws; a module that
 * is missing or fails to load gives `undefined`.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function ownDir(): string | undefined {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}

function roots(): string[] {
  const out = [process.cwd()];
  const main = process.argv[1];
  if (main) out.push(dirname(resolve(main)));
  const own = ownDir();
  if (own) out.push(own);
  return out;
}

/** Whether `name` is installed where the app or this package can see it (no code is loaded). */
export function installed(name: string, from: string[] = roots()): boolean {
  try {
    for (const root of from) {
      let dir = resolve(root);
      for (;;) {
        if (existsSync(join(dir, "node_modules", name, "package.json"))) return true;
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
  } catch {
    // unreadable folder: treat as missing
  }
  return false;
}

// `import()` kept as written in both builds (the CJS build must not turn it into require()).
const dynamicImport = (spec: string): Promise<unknown> => import(/* webpackIgnore: true */ spec);

/**
 * Load `spec` the way the app would: `require` in a CommonJS app (same
 * module instance the app gets), else `import()`; then from the current
 * folder (a package installed beside the app but not beside this one).
 */
export async function load<T = any>(spec: string): Promise<T | undefined> {
  if (typeof require === "function") {
    try {
      return require(spec) as T;
    } catch {
      // ES module only, or missing: try import()
    }
  }
  try {
    return (await dynamicImport(spec)) as T;
  } catch {
    // not beside this package
  }
  try {
    const req = createRequire(join(process.cwd(), "noop.js"));
    return (await dynamicImport(pathToFileURL(req.resolve(spec)).href)) as T;
  } catch {
    return undefined;
  }
}
