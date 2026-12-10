#!/usr/bin/env node
import { main } from "./cli.js";

main(process.argv.slice(2), {
  out: (s) => process.stdout.write(`${s}\n`),
  err: (s) => process.stderr.write(`${s}\n`),
  // The wrapped command was ended by a signal: end the same way.
  signal: (sig) => process.kill(process.pid, sig),
}).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 1;
  },
);
