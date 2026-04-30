// Local barrel re-exporting the public Plugin SDK surface this extension depends on.
// Keeps `index.ts` free of direct `openclaw/plugin-sdk/*` imports per the
// extension-package boundary guardrail in AGENTS.md.
export { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
export type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
