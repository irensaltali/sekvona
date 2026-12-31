/** Project-scoped browser dispatch. Resolve aliases from the live project on
 * each call. Never forward list_profiles to the global profile library. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  McpError,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ProfileManager } from "@multizen/profile-manager";
import {
  createMultizenMcpServer,
  type ActivityLog,
  type BrowserDriver,
  type MultizenMcpServerOptions,
} from "@multizen/mcp-server";

/**
 * Page-drive tools exposed on a project-bound browser endpoint. Every one takes
 * a `profile_id` in the global surface; here it is injected and stripped from
 * the advertised schema. Profile-library tools are intentionally
 * absent so a bound client cannot enumerate or manage the library.
 */
export const BOUND_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  // Browser lifecycle — scoped to this project's bindings.
  "launch_profile",
  "close_profile",
  // Page-drive tools.
  "navigate",
  "click",
  "type",
  "extract",
  "screenshot",
  "evaluate_js",
  "wait_for_selector",
  "wait_for_navigation",
  "wait_for_load",
  "list_tabs",
  "activate_tab",
  "close_tab",
  "get_cookies",
  "set_cookies",
  "new_tab",
  // cdp_send stays opt-in via MULTIZEN_MCP_ALLOW_RAW_CDP even here; when the
  // global surface hides it, it is absent from this list too.
  "cdp_send",
]);

/**
 * Fields a bound caller must never set — they would break project
 * isolation. `profile_id` is injected by us; a client-supplied one is rejected.
 */
const FORBIDDEN_ARG_KEYS: ReadonlySet<string> = new Set<string>(["profile_id"]);

export interface ProfileBoundServerOptions {
  readonly profileManager: ProfileManager;
  readonly browserDriver: BrowserDriver;
  /** Read the current project allowlist for each tool call. */
  readonly bindings?: () => readonly { profileId: string; alias: string; isDefault: boolean }[];
  /** Initial default, also used by hosts with one fixed binding. */
  readonly boundProfileId: string;
  /** Optional shared activity log so bound calls stream into the app feed. */
  readonly activityLog?: ActivityLog;
  /** Optional lifecycle hooks (e.g. sync beforeLaunch) — reused verbatim. */
  readonly profileLifecycle?: MultizenMcpServerOptions["profileLifecycle"];
}

export interface ProfileBoundServer {
  readonly boundProfileId: string;
  createSessionServer(): Server;
  closeSessionServer(server: Server): Promise<void>;
  /** Tear down the internal client + linked global server. */
  close(): Promise<void>;
}

/**
 * Strip the `profile_id` property from a tool's advertised JSON input schema and
 * drop it from `required`, so a bound client never sees or supplies it.
 */
function stripProfileId(tool: Tool): Tool {
  const { profile_id: _hidden, ...properties } = tool.inputSchema.properties ?? {};
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...properties,
        profile: { type: "string", description: "Project alias from list_profiles. Omit for the default." },
      },
      required: (tool.inputSchema.required ?? []).filter(key => key !== "profile_id"),
    },
  };
}

/**
 * Build a project-bound browser MCP server. It advertises only the page-drive
 * tools (profile_id stripped) and injects the bound profile id on every call,
 * delegating to the shared, security-gated global dispatch for the actual work.
 *
 * The factory connects the internal dispatch. Each returned session server
 * must then be connected to its own transport.
 */
export async function createProfileBoundServer(
  opts: ProfileBoundServerOptions,
): Promise<ProfileBoundServer> {
  const { profileManager, browserDriver, boundProfileId } = opts;

  const bindings = opts.bindings ?? (() => [
    { profileId: boundProfileId, alias: "default", isDefault: true },
  ]);

  // The canonical, security-gated global server. Its dispatch is the single
  // source of truth for every tool body.
  const global = createMultizenMcpServer({
    profileManager,
    browserDriver,
    ...(opts.activityLog !== undefined ? { activityLog: opts.activityLog } : {}),
    ...(opts.profileLifecycle !== undefined ? { profileLifecycle: opts.profileLifecycle } : {}),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "multizen-bound-proxy", version: "0.3.0-pre" });
  await Promise.all([global.server.connect(serverTransport), client.connect(clientTransport)]);

  const sessionServers = new Set<Server>();
  const createSessionServer = (): Server => {
    const server = new Server(
      { name: "multizen-project-browser", version: "0.3.0-pre" },
      {
        capabilities: { tools: {} },
        instructions:
          "Use list_profiles to discover this project’s browser aliases. Pass profile on each " +
          "browser call to select an alias, or omit it for the default. No selection persists. " +
          "launch_profile defaults to headless=true. activate_tab cannot show a desktop window. " +
          "Only on explicit user request for manual login use headless=false to show the same session. " +
          "Reuse an existing desktop browser without disrupting user input. MCP cannot close " +
          "visible windows. Profile management tools (create/update/delete) are not available here.",
      },
    );

    server.setRequestHandler(ListToolsRequestSchema, async (_req, { signal }) => {
      const listed = await client.listTools(undefined, { signal, timeout: 5_000 });
      const tools = listed.tools.filter((t) => BOUND_TOOL_NAMES.has(t.name)).map(stripProfileId);
      tools.unshift({
        name: "list_profiles",
        description: "List only this project's browser aliases, default, availability and running state.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      });
      return { tools };
    });

    server.setRequestHandler(CallToolRequestSchema, async (req, { signal }): Promise<CallToolResult> => {
      const name = req.params.name;
      if (name !== "list_profiles" && !BOUND_TOOL_NAMES.has(name)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: {
                  code: "FORBIDDEN",
                  message: `Tool ${name} is not available on a project-bound browser endpoint`,
                },
              }),
            },
          ],
        };
      }
      const args = (req.params.arguments ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(args)) {
        if (FORBIDDEN_ARG_KEYS.has(key)) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: {
                    code: "FORBIDDEN",
                    message: `Argument "${key}" is not allowed on a project-bound endpoint`,
                  },
                }),
              },
            ],
          };
        }
      }
      const rows = bindings();
      if (name === "list_profiles") {
        const profiles = rows.map(({ profileId, alias, isDefault }) => {
          const local = profileManager.get(profileId);
          return {
            alias, name: local?.name ?? null, default: isDefault,
            available: !!local, running: !!local && browserDriver.isRunning(profileId),
          };
        });
        return { content: [{ type: "text", text: JSON.stringify({ profiles }) }] };
      }
      const { profile, ...options } = args;
      const selected = rows.find(row => profile === undefined ? row.isDefault : row.alias === profile);
      if (!selected || !profileManager.get(selected.profileId)) {
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: {
            code: selected ? "PROFILE_UNAVAILABLE" : "UNKNOWN_PROFILE",
            message: "Profile unavailable for this project. Check list_profiles before retrying.",
          } }) }],
        };
      }
      const injected = { ...options, profile_id: selected.profileId };
      // Leave room for the default 30s page waits and return before the Codex
      // timeout. Cancellation releases the request, never the browser profile.
      const timeout = name === "list_tabs" ? 8_000 : name === "launch_profile" ? 35_000 : 40_000;
      try {
        return await client.callTool({ name, arguments: injected }, undefined, {
          signal, timeout,
        }) as CallToolResult;
      } catch (error) {
        if (!(error instanceof McpError) || error.code !== ErrorCode.RequestTimeout) throw error;
        return {
          isError: true,
          content: [{
            type: "text",
            text: JSON.stringify({ error: {
              code: "TIMEOUT",
              message: `${name} did not respond within ${timeout / 1000}s. The action may still finish. Check the profile state before retrying.`,
            } }),
          }],
        };
      }
    });

    sessionServers.add(server);
    return server;
  };

  const closeSessionServer = async (sessionServer: Server): Promise<void> => {
    if (!sessionServers.delete(sessionServer)) return;
    await sessionServer.close().catch(() => {});
  };

  return {
    boundProfileId,
    createSessionServer,
    closeSessionServer,
    close: async (): Promise<void> => {
      await Promise.all([...sessionServers].map(closeSessionServer));
      await client.close().catch(() => {});
      await global.server.close().catch(() => {});
    },
  };
}
