/**
 * A throwaway app folder laid out the way `npm install foxtrail-sdk`
 * would lay it out next to a survey framework install: the framework's
 * node_modules linked in, a real copy of this package (package.json + dist),
 * and this package's dependencies placed as npm would (shared when the app
 * has the same major version, nested under the package otherwise).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** Framework installs, one folder per framework (FOXTRAIL_SURVEY_TS); tests skip without it. */
export const SURVEY = process.env.FOXTRAIL_SURVEY_TS ?? "";

function major(dir: string): number | undefined {
  try {
    return Number(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version.split(".")[0]);
  } catch {
    return undefined;
  }
}

function linkModules(from: string, to: string): void {
  for (const entry of readdirSync(from)) {
    if (entry.startsWith(".")) continue;
    const src = join(from, entry);
    if (entry.startsWith("@")) {
      mkdirSync(join(to, entry), { recursive: true });
      for (const sub of readdirSync(src)) {
        const dst = join(to, entry, sub);
        if (!existsSync(dst)) symlinkSync(join(src, sub), dst, "dir");
      }
    } else if (!existsSync(join(to, entry))) {
      symlinkSync(src, join(to, entry), "dir");
    }
  }
}

export function surveyInstalled(framework: string, needs: string[]): boolean {
  return !!SURVEY && needs.every((n) => existsSync(join(SURVEY, framework, "node_modules", n, "package.json")));
}

export function makeProject(framework: string): string {
  const proj = tempDir(`foxtrail-it-${framework}-`);
  const nm = join(proj, "node_modules");
  mkdirSync(nm);
  linkModules(join(SURVEY, framework, "node_modules"), nm);
  const pkg = join(nm, "foxtrail-sdk");
  mkdirSync(pkg);
  cpSync(join(ROOT, "package.json"), join(pkg, "package.json"));
  cpSync(join(ROOT, "dist"), join(pkg, "dist"), { recursive: true });
  const ours = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).dependencies as Record<string, string>;
  for (const dep of Object.keys(ours)) {
    const mine = join(ROOT, "node_modules", dep);
    const theirs = join(nm, dep);
    if (!existsSync(theirs)) {
      mkdirSync(join(theirs, ".."), { recursive: true });
      symlinkSync(mine, theirs, "dir");
    } else if (major(theirs) !== major(mine)) {
      const nested = join(pkg, "node_modules", dep);
      mkdirSync(join(nested, ".."), { recursive: true });
      symlinkSync(mine, nested, "dir");
    }
  }
  return proj;
}

export function script(name: string): string {
  return readFileSync(join(ROOT, "test", "integration", "scripts", name), "utf8");
}
