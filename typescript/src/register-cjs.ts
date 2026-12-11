/**
 * `node -r foxtrail-sdk/register agent.js` (CommonJS preload).
 * Framework switches finish in the background, before the app's first
 * asynchronous step in practice.
 */
import { start } from "./index.js";

void start();
