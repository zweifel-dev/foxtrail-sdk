// Build-time stand-in so the package builds without the (large, optional)
// Claude Agent SDK installed. dist/claude.d.ts points at the real SDK types.
declare module "@anthropic-ai/claude-agent-sdk" {
  export function query(params: any): any;
}
