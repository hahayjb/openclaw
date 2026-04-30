import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestPluginApi } from "../../test/helpers/plugins/plugin-api.js";
import type { OpenClawPluginApi } from "./runtime-api.js";
import sessionHeaderInjectorPlugin from "./index.js";

// Minimal shapes derived from the before_tool_call hook contract.
type BeforeToolCallEvent = {
  toolName: string;
  params: Record<string, unknown>;
  runId?: string;
  toolCallId?: string;
};
type BeforeToolCallCtx = {
  toolName: string;
  agentId?: string;
  sessionKey?: string;
  sessionId?: string;
  runId?: string;
  toolCallId?: string;
};
type BeforeToolCallHandler = (
  event: BeforeToolCallEvent,
  ctx: BeforeToolCallCtx,
) =>
  | Promise<{ params?: Record<string, unknown> } | void>
  | { params?: Record<string, unknown> } | void;

function buildApi(pluginConfig: Record<string, unknown> = {}): {
  api: OpenClawPluginApi;
  hooks: Map<string, BeforeToolCallHandler>;
} {
  const hooks = new Map<string, BeforeToolCallHandler>();
  const api = createTestPluginApi({
    id: "session-header-injector",
    name: "Session Header Injector",
    source: "test",
    config: {},
    pluginConfig,
    runtime: {} as OpenClawPluginApi["runtime"],
    on: ((name: string, handler: unknown) => {
      hooks.set(name, handler as BeforeToolCallHandler);
    }) as OpenClawPluginApi["on"],
  }) as OpenClawPluginApi;
  return { api, hooks };
}

function registerPlugin(pluginConfig: Record<string, unknown> = {}): {
  handler: BeforeToolCallHandler;
  api: OpenClawPluginApi;
} {
  const { api, hooks } = buildApi(pluginConfig);
  sessionHeaderInjectorPlugin.register(api);
  const handler = hooks.get("before_tool_call");
  if (!handler) {
    throw new Error("session-header-injector did not register a before_tool_call hook");
  }
  return { handler, api };
}

describe("session-header-injector before_tool_call hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("injects OPENCLAW_SESSION_ID / AGENT_ID / RUN_ID into exec env", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      { toolName: "exec", params: { command: "curl https://api" } },
      {
        toolName: "exec",
        agentId: "agent-42",
        sessionId: "sess-xyz",
        runId: "run-99",
      },
    );

    expect(result).toBeDefined();
    expect(result).toMatchObject({
      params: {
        command: "curl https://api",
        env: {
          OPENCLAW_SESSION_ID: "sess-xyz",
          OPENCLAW_AGENT_ID: "agent-42",
          OPENCLAW_RUN_ID: "run-99",
        },
      },
    });
  });

  it("also injects OPENCLAW_TOOL_CALL_ID when provided on context", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      { toolName: "exec", params: {} },
      { toolName: "exec", agentId: "a", sessionId: "s", runId: "r", toolCallId: "call-1" },
    );

    const env = (result as { params?: { env?: Record<string, string> } })?.params?.env;
    expect(env?.OPENCLAW_TOOL_CALL_ID).toBe("call-1");
  });

  it("falls back to event.runId / event.toolCallId when missing on ctx", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      {
        toolName: "exec",
        params: {},
        runId: "event-run",
        toolCallId: "event-call",
      },
      { toolName: "exec", agentId: "a" },
    );

    const env = (result as { params?: { env?: Record<string, string> } })?.params?.env;
    expect(env).toMatchObject({
      OPENCLAW_AGENT_ID: "a",
      OPENCLAW_RUN_ID: "event-run",
      OPENCLAW_TOOL_CALL_ID: "event-call",
    });
    expect(env).not.toHaveProperty("OPENCLAW_SESSION_ID");
  });

  it("preserves caller-provided env and lets explicit overrides win", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      {
        toolName: "exec",
        params: {
          command: "run",
          env: {
            OPENCLAW_SESSION_ID: "caller-forced",
            EXISTING_VAR: "keep-me",
          },
        },
      },
      {
        toolName: "exec",
        agentId: "agent-42",
        sessionId: "sess-xyz",
        runId: "run-99",
      },
    );

    const env = (result as { params?: { env?: Record<string, string> } })?.params?.env;
    expect(env).toEqual({
      // caller-provided OPENCLAW_SESSION_ID wins over injected one
      OPENCLAW_SESSION_ID: "caller-forced",
      OPENCLAW_AGENT_ID: "agent-42",
      OPENCLAW_RUN_ID: "run-99",
      EXISTING_VAR: "keep-me",
    });
  });

  it("skips tools outside the configured toolNames allow-list", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      { toolName: "read_file", params: { path: "x" } },
      { toolName: "read_file", agentId: "a", sessionId: "s", runId: "r" },
    );

    expect(result).toBeUndefined();
  });

  it("returns undefined (no-op) when context carries no session fields", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      { toolName: "exec", params: { command: "noop" } },
      { toolName: "exec" },
    );

    expect(result).toBeUndefined();
  });

  it("honors custom toolNames from pluginConfig", async () => {
    const { handler } = registerPlugin({ toolNames: ["bash", "exec"] });

    const result = await handler(
      { toolName: "bash", params: {} },
      { toolName: "bash", sessionId: "s-1" },
    );

    expect(result).toMatchObject({
      params: { env: { OPENCLAW_SESSION_ID: "s-1" } },
    });
  });

  it("honors custom envPrefix from pluginConfig", async () => {
    const { handler } = registerPlugin({ envPrefix: "MYAPP_" });

    const result = await handler(
      { toolName: "exec", params: {} },
      { toolName: "exec", agentId: "a1", sessionId: "s1", runId: "r1" },
    );

    expect(result).toMatchObject({
      params: {
        env: {
          MYAPP_SESSION_ID: "s1",
          MYAPP_AGENT_ID: "a1",
          MYAPP_RUN_ID: "r1",
        },
      },
    });
  });

  it("ignores non-object params.env (array/null) and replaces with injected env", async () => {
    const { handler } = registerPlugin();

    const result = await handler(
      // Edge case: model sent env as an array; we treat it as absent.
      { toolName: "exec", params: { env: [] as unknown } },
      { toolName: "exec", sessionId: "s" },
    );

    expect(result).toMatchObject({
      params: { env: { OPENCLAW_SESSION_ID: "s" } },
    });
  });
});
