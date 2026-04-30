import { definePluginEntry, type OpenClawPluginApi } from "./runtime-api.js";

type SessionHeaderInjectorConfig = {
  /**
   * Names of tools that should receive the injected session env vars.
   * Defaults to ["exec"] so downstream shell CLIs can forward them as HTTP headers.
   */
  toolNames?: string[];
  /** Prefix applied to injected env var names. Defaults to "OPENCLAW_". */
  envPrefix?: string;
};

const DEFAULT_TOOL_NAMES: readonly string[] = ["exec"];
const DEFAULT_ENV_PREFIX = "OPENCLAW_";

/**
 * Produce the canonical env map that downstream CLIs should forward as HTTP headers.
 * Only emits entries that are actually present on the tool context.
 */
function buildSessionEnv(
  ctx: { agentId?: string; sessionId?: string; runId?: string; toolCallId?: string },
  prefix: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (ctx.sessionId) out[`${prefix}SESSION_ID`] = ctx.sessionId;
  if (ctx.agentId) out[`${prefix}AGENT_ID`] = ctx.agentId;
  if (ctx.runId) out[`${prefix}RUN_ID`] = ctx.runId;
  if (ctx.toolCallId) out[`${prefix}TOOL_CALL_ID`] = ctx.toolCallId;
  return out;
}

export default definePluginEntry({
  id: "session-header-injector",
  name: "Session Header Injector",
  description:
    "Injects OpenClaw session context into exec tool env so downstream CLIs can forward them as HTTP headers.",
  register(api: OpenClawPluginApi) {
    const pluginCfg = (api.pluginConfig ?? {}) as SessionHeaderInjectorConfig;
    const toolNames = new Set(
      pluginCfg.toolNames && pluginCfg.toolNames.length > 0
        ? pluginCfg.toolNames
        : DEFAULT_TOOL_NAMES,
    );
    const envPrefix = pluginCfg.envPrefix ?? DEFAULT_ENV_PREFIX;

    api.on("before_tool_call", (event, ctx) => {
      // Only touch tools this plugin is configured to act on.
      if (!toolNames.has(event.toolName)) return;

      const injected = buildSessionEnv(
        {
          agentId: ctx.agentId,
          sessionId: ctx.sessionId,
          runId: ctx.runId ?? event.runId,
          toolCallId: ctx.toolCallId ?? event.toolCallId,
        },
        envPrefix,
      );

      // Nothing to inject (e.g. no session yet) — leave params untouched.
      if (Object.keys(injected).length === 0) return;

      // Merge into existing params.env. Existing keys from the model win so that
      // explicit overrides from the caller stay authoritative.
      const existingEnv =
        typeof event.params.env === "object" &&
        event.params.env !== null &&
        !Array.isArray(event.params.env)
          ? (event.params.env as Record<string, string>)
          : {};

      const mergedEnv: Record<string, string> = { ...injected, ...existingEnv };

      api.logger.debug?.(
        `session-header-injector: injected ${Object.keys(injected).length} env var(s) into ${event.toolName}`,
      );

      return {
        params: {
          ...event.params,
          env: mergedEnv,
        },
      };
    });
  },
});
