import { AppUpdateSchedule } from "./AppUpdateSchedule.ts";
import { BRAND } from "./brand";
import { app } from "electron";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import electronUpdater from "electron-updater";
import type { UpdateInfo, ProgressInfo } from "electron-updater";
import type { AppSettings } from "@multizen/settings-store";
import type { UpdateStatus } from "@multizen/types";

// electron-updater is CommonJS; in our ESM main we pull `autoUpdater` off the
// default export rather than a named import (which the CJS↔ESM interop doesn't
// reliably provide).
const { autoUpdater } = electronUpdater;

const RELEASES = "https://github.com/irensaltali/sekvona/releases";

interface UpdaterEvents {
  status: (status: UpdateStatus) => void;
}

interface UpdaterServiceOptions {
  /** Live accessor for current settings (re-read each time, never cached). */
  getSettings: () => AppSettings;
}

/**
 * App self-update via electron-updater, wrapped so the renderer sees a single
 * {@link UpdateStatus} stream (mirrors {@link ChromiumBootstrap}).
 *
 * Apple handles App Store and TestFlight updates. GitHub packages install
 * updates themselves when their packaging channel supports it.
 */
export class UpdaterService extends EventEmitter {
  private status: UpdateStatus = { kind: "idle" };
  private lastCheckedAt = 0;
  private lastManual = false;
  private pendingVersion: string | null = null;
  private readonly schedule = new AppUpdateSchedule(
    async (manual) => {
      this.lastManual = manual;
      const result = await autoUpdater.checkForUpdates();
      this.lastCheckedAt = Date.now();
      // The feed check can resolve before the automatic download fails.
      await result?.downloadPromise;
    },
    (error) => this.handleError(error),
  );
  private started = false;
  private readonly getSettings: () => AppSettings;
  private readonly isMac = process.platform === "darwin";

  readonly updateMode = this.getUpdateMode();

  private getUpdateMode(): "apple" | "manual" | "automatic" {
    if (process.mas) return "apple";
    if (!this.isMac) return "automatic";
    if (!app.isPackaged) return "manual";

    try {
      const metadata = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
      if (metadata.sekvonaSignedMacUpdates === true) return "automatic";
    } catch {
      // Older or incomplete packages use the DMG link.
    }
    return "manual";
  }

  constructor(opts: UpdaterServiceOptions) {
    super();
    this.getSettings = opts.getSettings;
  }

  override on<K extends keyof UpdaterEvents>(event: K, listener: UpdaterEvents[K]): this {
    return super.on(event, listener);
  }
  override emit<K extends keyof UpdaterEvents>(
    event: K,
    ...args: Parameters<UpdaterEvents[K]>
  ): boolean {
    return super.emit(event, ...args);
  }

  getStatus(): UpdateStatus {
    return this.status;
  }

  /** Epoch ms of the last completed check, or 0 if never. */
  getLastCheckedAt(): number {
    return this.lastCheckedAt;
  }

  /** Wire electron-updater and schedule background checks. Safe to call once. */
  init(): void {
    if (this.started) return; // idempotent — never double-wire listeners/timers
    this.started = true;
    if (!app.isPackaged || process.mas) {
      // Store builds update through Apple; development has no update feed.
      return;
    }
    autoUpdater.autoDownload = this.updateMode === "automatic";
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.fullChangelog = false;

    this.wireEvents();

    this.schedule.setEnabled(this.getSettings().autoUpdate, true);
  }

  /** Manual check from the UI — bypasses the time gate but not the in-flight guard. */
  async checkForUpdates(opts: { manual: boolean }): Promise<UpdateStatus> {
    if (!app.isPackaged || process.mas) {
      this.set(opts.manual ? { kind: "up-to-date", version: app.getVersion() } : { kind: "idle" });
      return this.status;
    }
    await this.schedule.run(opts.manual);
    return this.status;
  }

  /** Apply a staged GitHub update and relaunch. */
  installAndRestart(): void {
    if (this.updateMode !== "automatic" || this.status.kind !== "ready") return;
    autoUpdater.quitAndInstall();
  }

  /**
   * Build the download URL for a version. macOS → the arch-matched DMG asset;
   * other platforms → the release page (fallback only).
   */
  downloadUrlFor(version: string): string {
    if (this.isMac) {
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      return `${RELEASES}/download/v${version}/${BRAND.name}-mac-${arch}.dmg`;
    }
    return `${RELEASES}/tag/v${version}`;
  }

  /** Re-evaluate after settings change (e.g. autoUpdate toggled on). */
  onSettingsChanged(): void {
    if (!app.isPackaged || process.mas) return;
    this.schedule.setEnabled(this.getSettings().autoUpdate);
  }

  stop(): void {
    this.schedule.setEnabled(false);
  }

  // ─── internals ──────────────────────────────────────────────────────

  private set(next: UpdateStatus): void {
    this.status = next;
    const detail = "version" in next ? ` ${next.version}` : "";
    process.stderr.write(`[updater] ${next.kind}${detail}\n`);
    this.emit("status", next);
  }

  /** True while we hold a terminal, user-actionable state we must not downgrade. */
  private isStaged(): boolean {
    return this.status.kind === "ready" || this.status.kind === "available";
  }

  private wireEvents(): void {
    autoUpdater.on("checking-for-update", () => {
      // Don't wipe an already-staged update with a transient "checking".
      if (!this.isStaged()) this.set({ kind: "checking" });
    });

    autoUpdater.on("update-available", (info: UpdateInfo) => {
      this.pendingVersion = info.version;
      if (this.updateMode === "manual") {
        this.set({
          kind: "available",
          version: info.version,
          downloadUrl: this.downloadUrlFor(info.version),
        });
      }
      // Automatic downloads report progress and completion separately.
    });

    autoUpdater.on("update-not-available", () => {
      // Keep a staged "ready"/"available" — a re-check must not hide a pending
      // restart (e.g. if the published release was yanked after we staged it).
      if (this.isStaged()) return;
      this.set(
        this.lastManual ? { kind: "up-to-date", version: app.getVersion() } : { kind: "idle" },
      );
    });

    autoUpdater.on("download-progress", (p: ProgressInfo) => {
      this.set({
        kind: "downloading",
        version: this.pendingVersion ?? app.getVersion(),
        percent: Math.round(p.percent),
        bytesPerSecond: p.bytesPerSecond,
      });
    });

    autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      this.set({ kind: "ready", version: info.version });
    });

    autoUpdater.on("error", (err: Error) => this.handleError(err));
  }

  private handleError(err: Error): void {
    const msg = err?.message ?? "Update failed";
    // Environment genuinely can't self-update (Linux not launched as a real
    // .AppImage) — treat as "nothing to do", not a user-facing error.
    if (/APPIMAGE/i.test(msg)) {
      this.set({ kind: "idle" });
      return;
    }
    if (this.isMac && this.pendingVersion && /signature|not signed|code sign/i.test(msg)) {
      this.set({
        kind: "available",
        version: this.pendingVersion,
        downloadUrl: this.downloadUrlFor(this.pendingVersion),
      });
      return;
    }
    this.set({ kind: "error", message: msg });
  }
}
