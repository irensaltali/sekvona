/**
 * Electron adapter for the gateway IPC.
 *
 * Deliberately thin: everything that can be tested without Electron lives in
 * {@link registerGatewayHandlers}, and this file exists only to supply the real
 * `ipcMain`. Keeping the import isolated here is what lets the node:test suites
 * exercise the wiring at all.
 */

import { ipcMain } from "electron";

import type { GatewayController } from "./GatewayController.ts";
import {
  registerGatewayHandlers,
  type GatewayIpcHost,
} from "./registerGatewayHandlers.ts";

export type { GatewayIpcHost, IpcRegistrar } from "./registerGatewayHandlers.ts";
export { GATEWAY_IPC_CHANNELS } from "./gatewayIpcChannels.ts";

/**
 * Validate that an IPC call comes from a trusted app frame. In production the
 * renderer loads as a file: URL; in dev it loads from the Vite dev server.
 * Any other origin is rejected so a compromised web frame cannot invoke
 * privileged gateway handlers via the process-wide ipcMain.
 */
function isTrustedFrame(frameUrl: string): boolean {
  if (frameUrl.startsWith("file://")) return true;
  const devOrigin = process.env.ELECTRON_RENDERER_URL;
  if (devOrigin) {
    try {
      return new URL(frameUrl).origin === new URL(devOrigin).origin;
    } catch {
      return false;
    }
  }
  return false;
}

export function registerGatewayIpc(
  controller: GatewayController,
  host: GatewayIpcHost,
): void {
  // Electron types `handle`'s listener with a concrete event and `any[]` rest
  // args. Under strictFunctionTypes that cannot be reconciled with a registrar
  // precise enough to typecheck the handlers themselves, so the adaptation is
  // done here — one cast, at the boundary, instead of loosening every handler.
  registerGatewayHandlers(
    {
      handle: (channel, listener) =>
        ipcMain.handle(channel, (event, ...args) => {
          const frameUrl = event.senderFrame?.url ?? "";
          if (!isTrustedFrame(frameUrl)) {
            throw new Error(`gateway IPC call from untrusted frame: ${frameUrl}`);
          }
          return (listener as (e: typeof event, ...a: unknown[]) => unknown)(event, ...args);
        }),
    },
    controller,
    host,
  );
}
