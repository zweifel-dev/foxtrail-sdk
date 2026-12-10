import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Tests that run the built package (register, bin, integration) need dist/.
export default function setup(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  execSync("npm run build", { cwd: root, stdio: "ignore" });
}
