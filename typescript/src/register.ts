/**
 * `node --import foxtrail-agent-trail/register agent.js`: start before the
 * app's own code runs. Node waits for this module (and the framework
 * switches) before loading the app.
 */
import { start } from "./index.js";

await start();
