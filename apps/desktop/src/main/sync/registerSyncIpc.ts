/**
 * Focused registration of all sync-related IPC handlers.
 *
 * Every handler returns a serializable {@link SyncOpResult} envelope (never
 * throws across IPC) so the renderer can branch on `ok`. Errors are converted
 * to redacted {@link SyncErrorView}s. Secret values are ONLY ever accepted as
 * inputs (save) and never read back.
 */

import { ipcMain } from "electron";
import { isSyncError, SyncErrorCode } from "@multizen/sync-core";
import type { SyncController } from "./SyncController.ts";
import type {
  BootstrapSummary,
  DisableProfileSyncResult,
  ProfileSyncStatusView,
  SecretKind,
  StorageTestResult,
  SyncConfigView,
  SyncDiagnostics,
  SyncDiagnosticsExport,
  SyncErrorView,
  SyncOpResult,
} from "./types.ts";

function toErrorView(err: unknown): SyncErrorView {
  if (isSyncError(err)) return { code: err.code, message: err.message };
  return {
    code: SyncErrorCode.Internal,
    message: err instanceof Error ? err.message : String(err),
  };
}

async function wrap<T>(fn: () => Promise<T> | T): Promise<SyncOpResult<T>> {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: toErrorView(err) };
  }
}

/**
 * Reject IPC calls from frames that are not the trusted app renderer.
 * In production the renderer loads as file://; in dev from the Vite dev server.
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

function guardedWrap<T>(
  frameUrl: string,
  fn: () => Promise<T> | T,
): Promise<SyncOpResult<T>> {
  if (!isTrustedFrame(frameUrl)) {
    return Promise.resolve({
      ok: false,
      error: { code: SyncErrorCode.Internal, message: "sync IPC call from untrusted frame" },
    });
  }
  return wrap(fn);
}

export function registerSyncIpc(controller: SyncController): void {
  ipcMain.handle("sync:diagnostics", (e): Promise<SyncOpResult<SyncDiagnostics>> =>
    guardedWrap(e.senderFrame?.url ?? "", () => controller.diagnostics()),
  );
  ipcMain.handle(
    "sync:exportDiagnostics",
    (e, profileId?: string): Promise<SyncOpResult<SyncDiagnosticsExport>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.exportDiagnostics(profileId)),
  );
  ipcMain.handle("sync:getConfig", (e): SyncConfigView | SyncOpResult<never> => {
    if (!isTrustedFrame(e.senderFrame?.url ?? "")) {
      return { ok: false, error: { code: SyncErrorCode.Internal, message: "untrusted frame" } };
    }
    return controller.configView();
  });
  ipcMain.handle(
    "sync:updateConfig",
    (e, patch: Partial<SyncConfigView>): Promise<SyncOpResult<SyncConfigView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.updateConfig(patch)),
  );
  ipcMain.handle(
    "sync:saveSecret",
    (e, kind: SecretKind, value: string): Promise<SyncOpResult> =>
      guardedWrap(e.senderFrame?.url ?? "", async () => {
        await controller.saveSecret(kind, value);
        return undefined;
      }),
  );
  ipcMain.handle(
    "sync:deleteSecret",
    (e, kind: SecretKind): Promise<SyncOpResult> =>
      guardedWrap(e.senderFrame?.url ?? "", async () => {
        await controller.deleteSecret(kind);
        return undefined;
      }),
  );
  ipcMain.handle("sync:testCoordination", (e): Promise<SyncOpResult<StorageTestResult>> =>
    guardedWrap(e.senderFrame?.url ?? "", () => controller.testStorageCoordination()),
  );

  // Per-profile
  ipcMain.handle(
    "sync:status",
    (e, profileId: string): SyncOpResult<ProfileSyncStatusView> => {
      if (!isTrustedFrame(e.senderFrame?.url ?? "")) {
        return { ok: false, error: { code: SyncErrorCode.Internal, message: "untrusted frame" } };
      }
      try {
        return { ok: true, value: controller.status(profileId) };
      } catch (err) {
        return { ok: false, error: toErrorView(err) };
      }
    },
  );
  ipcMain.handle(
    "sync:enable",
    (e, profileId: string, enabled: boolean): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.enable(profileId, enabled)),
  );
  ipcMain.handle(
    "sync:acquire",
    (e, profileId: string): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.acquire(profileId)),
  );
  ipcMain.handle(
    "sync:release",
    (e, profileId: string): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.release(profileId)),
  );
  ipcMain.handle(
    "sync:backup",
    (e, profileId: string): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.backupAndPublish(profileId)),
  );
  ipcMain.handle(
    "sync:restore",
    (
      e,
      profileId: string,
      keepLocalAsConflict: boolean,
    ): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () =>
        controller.restoreLatest(profileId, { keepLocalAsConflict }),
      ),
  );
  ipcMain.handle(
    "sync:connectExisting",
    (e, profileId: string): Promise<SyncOpResult<{ profileId: string }>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.connectExisting(profileId)),
  );

  // Whole-library automatic sync: status + explicit "Sync all" retry.
  ipcMain.handle("sync:bootstrapStatus", (e): SyncOpResult<BootstrapSummary> => {
    if (!isTrustedFrame(e.senderFrame?.url ?? "")) {
      return { ok: false, error: { code: SyncErrorCode.Internal, message: "untrusted frame" } };
    }
    try {
      return { ok: true, value: controller.bootstrapStatus() };
    } catch (err) {
      return { ok: false, error: toErrorView(err) };
    }
  });
  ipcMain.handle("sync:syncAll", (e): Promise<SyncOpResult<BootstrapSummary>> =>
    guardedWrap(e.senderFrame?.url ?? "", () => controller.syncAll()),
  );

  // Destructive per-profile remote-disable (delete) + explicit re-enable.
  ipcMain.handle(
    "sync:disableAndDeleteRemote",
    (e, profileId: string): Promise<SyncOpResult<DisableProfileSyncResult>> =>
      guardedWrap(e.senderFrame?.url ?? "", () =>
        controller.disableProfileSyncAndDeleteRemote(profileId),
      ),
  );
  ipcMain.handle(
    "sync:reEnable",
    (e, profileId: string): Promise<SyncOpResult<ProfileSyncStatusView>> =>
      guardedWrap(e.senderFrame?.url ?? "", () => controller.reEnableProfileSync(profileId)),
  );
}

/** Channel names the controller emits progress on (for preload subscription). */
export const SYNC_PROGRESS_CHANNEL = "sync:progress";
