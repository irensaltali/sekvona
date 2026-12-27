import type { ManualPage } from "./ManualPage.ts";
import { EventEmitter } from "node:events";
import { resolveEngine } from "@multizen/types";
import type { BrowserEngine, LaunchedProfile, ProfileId } from "@multizen/types";
import type { BrowserDriver } from "@multizen/mcp-server";
import type { ProfileManager } from "@multizen/profile-manager";
import type { EngineRegistry } from "./engineRegistry.ts";
import { isChromiumEngine } from "./engineRegistry.ts";
import {
  browserDataDirForEngine,
  type ChromiumBrowserDriver,
  type RunningStateChange,
} from "./ChromiumBrowserDriver.ts";
import { camoufoxConfigForProfile } from "./firefoxFingerprint.ts";
// Type-only: the concrete module (which statically imports camoufox-js +
// playwright-core) is loaded lazily, so Chromium-only sessions never pull it in.
import type { FirefoxBrowserDriver } from "./FirefoxBrowserDriver.ts";

interface EngineRouterEvents {
  "running-changed": (change: RunningStateChange) => void;
}

export interface EngineRouterOptions {
  profileManager: ProfileManager;
  engineRegistry: EngineRegistry;
  /** The app-wide default engine for profiles that haven't pinned one. */
  getDefaultEngine: () => BrowserEngine;
  /** The already-constructed Chromium driver (owns companion-install wiring). */
  chromiumDriver: ChromiumBrowserDriver;
}

/**
 * The BrowserDriver the app and MCP server talk to. It resolves each profile's
 * engine and delegates to that engine's driver — Chromium (CloakBrowser) or
 * Firefox (Camoufox). A profile is BOUND to the driver it launched on, so every
 * later verb (and close) goes to that same driver even if the profile's stored
 * engine field later changes — a running profile is never orphaned. Because the
 * Firefox driver isn't constructed until a Camoufox profile first launches,
 * camoufox-js + playwright-core stay out of the Chromium-only startup path.
 */
export class EngineRouter extends EventEmitter implements BrowserDriver {
  private readonly profileManager: ProfileManager;
  private readonly engineRegistry: EngineRegistry;
  private readonly getDefaultEngine: () => BrowserEngine;
  private readonly chromiumDriver: ChromiumBrowserDriver;
  private firefoxDriver: FirefoxBrowserDriver | null = null;
  /** Cached init promise so concurrent first-Camoufox launches don't construct two drivers. */
  private firefoxDriverInit: Promise<BrowserDriver> | null = null;
  /** profileId → the driver it launched on (bound at launch, cleared on close). */
  private readonly bindings = new Map<ProfileId, BrowserDriver>();
  private readonly background = new Set<ProfileId>();
  /** Per-profile in-flight launch promises — deduplicates concurrent launch() calls. */
  private readonly launching = new Map<ProfileId, Promise<LaunchedProfile>>();
  /** Profiles with a close() in progress — blocks concurrent relaunches. */
  private readonly closing = new Set<ProfileId>();
  /** Set during closeAll() — blocks new launches after shutdown begins. */
  private shuttingDown = false;

  constructor(opts: EngineRouterOptions) {
    super();
    this.profileManager = opts.profileManager;
    this.engineRegistry = opts.engineRegistry;
    this.getDefaultEngine = opts.getDefaultEngine;
    this.chromiumDriver = opts.chromiumDriver;
    this.chromiumDriver.on("running-changed", (c) => this.onSubEvent(c));
  }

  override on<K extends keyof EngineRouterEvents>(event: K, listener: EngineRouterEvents[K]): this {
    return super.on(event, listener);
  }

  override emit<K extends keyof EngineRouterEvents>(
    event: K,
    ...args: Parameters<EngineRouterEvents[K]>
  ): boolean {
    return super.emit(event, ...args);
  }

  private onSubEvent(change: RunningStateChange): void {
    if (change.kind === "closed") {
      this.bindings.delete(change.profileId);
      this.background.delete(change.profileId);
    }
    if (change.kind !== "launched") this.emit("running-changed", change);
  }

  /** The engine a not-yet-running profile would launch on. */
  private engineFor(profileId: ProfileId): BrowserEngine {
    const profile = this.profileManager.get(profileId);
    return resolveEngine(profile?.engine, this.getDefaultEngine());
  }

  /** Lazily construct the Firefox driver on first Camoufox launch. */
  private async firefox(): Promise<BrowserDriver> {
    // Cache the init promise, not just the result, so concurrent first launches
    // don't each construct a separate driver and overwrite firefoxDriver.
    if (!this.firefoxDriverInit) {
      this.firefoxDriverInit = (async () => {
        const { FirefoxBrowserDriver } = await import("./FirefoxBrowserDriver.ts");
        // The camoufox binary is downloaded + located by CamoufoxBootstrap
        // (via CAMOUFOX_INSTALL_DIR); the driver lets camoufox-js resolve it, so
        // no executable path is threaded here.
        const driver = new FirefoxBrowserDriver({
          profileManager: this.profileManager,
          browserDataDir: (profile) => browserDataDirForEngine(profile.dataDir, "camoufox"),
          buildFingerprintConfig: (profile) => camoufoxConfigForProfile(profile),
        });
        driver.on("running-changed", (c) => this.onSubEvent(c));
        this.firefoxDriver = driver;
        return driver;
      })();
    }
    return this.firefoxDriverInit;
  }

  private async driverForEngine(engine: BrowserEngine): Promise<BrowserDriver> {
    if (isChromiumEngine(engine)) return this.chromiumDriver;
    if (engine === "camoufox") return this.firefox();
    throw new Error(`No driver for engine "${engine}"`);
  }

  /** The driver a RUNNING profile is bound to; throws if it isn't running. */
  private require(profileId: ProfileId): BrowserDriver {
    const driver = this.bindings.get(profileId);
    if (!driver) throw new Error(`Profile ${profileId} is not running`);
    return driver;
  }

  readonly desktopViews = new Set<ProfileId>();

  hasDesktopView(profileId: ProfileId): boolean {
    return this.desktopViews.has(profileId);
  }

  isHeadless(profileId: ProfileId): boolean {
    return this.background.has(profileId);
  }

  async launch(profileId: ProfileId, headless = false): Promise<LaunchedProfile> {
    if (this.shuttingDown) throw new Error("EngineRouter is shutting down");

    // If a close is in progress for this profile, let it finish first to avoid
    // starting a new browser while the old one is still tearing down.
    if (this.closing.has(profileId)) {
      throw new Error(`Profile ${profileId} is currently closing`);
    }

    const bound = this.bindings.get(profileId);
    const inFlight = this.launching.get(profileId);
    if (bound) return bound.launch(profileId, this.isHeadless(profileId));

    // Deduplicate concurrent launch() calls for the same profile: return the
    // in-flight promise rather than starting a second launch.
    if (inFlight) return inFlight;
    if (headless) this.background.add(profileId);

    const promise = (async () => {
      const engine = this.engineFor(profileId);
      // Binary-gate the launch on this engine (idempotent; the Chromium driver
      // also self-gates, the Firefox driver relies on this).
      await this.engineRegistry.get(engine).ensure();

      const driver = await this.driverForEngine(engine);
      const result = await driver.launch(profileId, headless);
      this.bindings.set(profileId, driver);
      this.emit("running-changed", { kind: "launched", profileId });
      return result;
    })();

    this.launching.set(profileId, promise);
    try {
      return await promise;
    } finally {
      this.launching.delete(profileId);
      if (!this.bindings.has(profileId)) this.background.delete(profileId);
    }
  }

  async close(profileId: ProfileId): Promise<void> {
    const driver = this.bindings.get(profileId);
    if (!driver) return;
    this.closing.add(profileId);
    try {
      await driver.close(profileId);
      // Only remove the binding after confirmed close to avoid orphaning a live
      // profile when the driver clears its state asynchronously on the close event.
      this.bindings.delete(profileId);
      this.background.delete(profileId);
    } finally {
      this.closing.delete(profileId);
    }
  }

  isRunning(profileId: ProfileId): boolean {
    const driver = this.bindings.get(profileId);
    return driver ? driver.isRunning(profileId) : false;
  }

  navigate(profileId: ProfileId, url: string): Promise<{ url: string }> {
    return this.require(profileId).navigate(profileId, url);
  }
  click(profileId: ProfileId, selector: string): Promise<{ ok: true }> {
    return this.require(profileId).click(profileId, selector);
  }
  type(profileId: ProfileId, selector: string, text: string): Promise<{ ok: true }> {
    return this.require(profileId).type(profileId, selector, text);
  }
  extract(profileId: ProfileId): Promise<{ result: unknown }> {
    return this.require(profileId).extract(profileId);
  }
  screenshot(profileId: ProfileId): Promise<{ pngBase64: string }> {
    return this.require(profileId).screenshot(profileId);
  }
  cdpSend(
    profileId: ProfileId,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    opts?: { safe?: boolean },
  ): Promise<unknown> {
    // Delegates to the bound driver: on a Camoufox profile that's the Firefox
    // driver, whose cdpSend throws "unsupported on this engine" (AC6).
    return this.require(profileId).cdpSend(profileId, method, params, sessionId, opts);
  }
  evaluateJs(profileId: ProfileId, expression: string, sessionId?: string): Promise<unknown> {
    return this.require(profileId).evaluateJs(profileId, expression, sessionId);
  }
  getCookies(profileId: ProfileId, urls: string[], sessionId?: string): Promise<unknown> {
    return this.require(profileId).getCookies(profileId, urls, sessionId);
  }
  setCookies(profileId: ProfileId, cookies: unknown[], sessionId?: string): Promise<unknown> {
    return this.require(profileId).setCookies(profileId, cookies, sessionId);
  }
  listTabs(profileId: ProfileId, sessionId?: string): Promise<unknown> {
    return this.require(profileId).listTabs(profileId, sessionId);
  }
  newTab(profileId: ProfileId, url?: string, sessionId?: string): Promise<unknown> {
    return this.require(profileId).newTab(profileId, url, sessionId);
  }
  activateTab(profileId: ProfileId, targetId: string, sessionId?: string): Promise<unknown> {
    return this.require(profileId).activateTab(profileId, targetId, sessionId);
  }
  closeTab(profileId: ProfileId, targetId: string, sessionId?: string): Promise<unknown> {
    return this.require(profileId).closeTab(profileId, targetId, sessionId);
  }

  async openTab(profileId: ProfileId, url: string): Promise<void> {
    const driver = this.require(profileId);
    if (driver === this.firefoxDriver) await this.firefoxDriver.newTab(profileId, url, undefined, true);
    else await this.chromiumDriver.openTab(profileId, url);
  }

  manualPage(profileId: string, target?: string): Promise<ManualPage> {
    if (!this.isHeadless(profileId)) throw new Error("Profile already has a desktop window");
    const driver = this.require(profileId);
    return driver === this.firefoxDriver
      ? this.firefoxDriver.manualPage(profileId, target)
      : this.chromiumDriver.manualPage(profileId, target);
  }

  countProcessesUsingDataDir(dataDir: string): Promise<number> {
    // The Chromium driver tracks processes by --user-data-dir; Firefox/Camoufox
    // doesn't expose countProcessesUsingDataDir, so we can only count Chromium
    // processes here. The sync quiescence guard should not rely solely on this
    // when Camoufox profiles may be running.
    return this.chromiumDriver.countProcessesUsingDataDir(dataDir).then((n): number => n ?? 0);
  }

  async closeAll(): Promise<void> {
    // Stop admitting new launches before sweeping drivers, so a launch waiting
    // on engine setup doesn't complete after the drivers have been torn down.
    this.shuttingDown = true;

    // Wait for all in-flight launches to settle (succeed or fail) before closing.
    await Promise.allSettled([...this.launching.values()]);

    // Shut down both drivers independently — a Chromium failure must not skip
    // the Firefox cleanup.
    const errors: unknown[] = [];
    await this.chromiumDriver.closeAll().catch((e) => errors.push(e));
    if (this.firefoxDriver) await this.firefoxDriver.closeAll().catch((e) => errors.push(e));
    this.bindings.clear();
    this.background.clear();
    if (errors.length > 0) throw errors[0];
  }
}
