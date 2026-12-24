import { existsSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionConfig } from "@multizen/types";
import type { ProfileManager } from "@multizen/profile-manager";
import { contentHashId } from "./crxPipeline.ts";
import { storeEntryDir } from "./extensionStore.ts";
import { compareVersions } from "./extensionVersion.ts";

const HOUR = 3_600_000;
const validId = /^[a-p]{32}$/;
const validVersion = /^\d{1,5}(?:\.\d{1,5}){0,3}$/;

interface Check {
  checkedAt: number;
  version: string;
  staged?: { name: string; hash: string };
}

interface Options {
  profiles: Pick<ProfileManager, "get" | "update" | "allExtensionRefs">;
  storeRoot: string;
  enabled: () => boolean;
  download: (id: string, current: string) => Promise<ExtensionConfig | null>;
}

/** One check per Web Store ID, with a durable handoff to the next cold launch. */
export class ExtensionUpdater {
  private readonly checks = new Map<string, Check>();
  private readonly statePath: string;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(private readonly opts: Options) {
    this.statePath = join(opts.storeRoot, "..", "extension-updates.json");
    try {
      const saved = JSON.parse(readFileSync(this.statePath, "utf8")) as Record<string, Check>;
      for (const [id, entry] of Object.entries(saved)) {
        if (
          !validId.test(id) ||
          !Number.isFinite(entry?.checkedAt) ||
          typeof entry.version !== "string" ||
          !validVersion.test(entry.version)
        )
          continue;
        if (
          entry.staged &&
          (typeof entry.staged.name !== "string" ||
            !validId.test(entry.staged.hash) ||
            !this.present(id, entry.version))
        )
          continue;
        this.checks.set(id, entry);
      }
    } catch {
      // A first run or an unreadable cache simply triggers a fresh check.
    }
  }

  private present(id: string, version: string): boolean {
    return existsSync(join(storeEntryDir(this.opts.storeRoot, id, version), "manifest.json"));
  }

  private candidate(id: string, entry: Check): ExtensionConfig {
    return {
      id,
      version: entry.version,
      name: entry.staged!.name,
      scope: "shared",
      source: "web-store",
      dir: "",
      enabled: true,
    };
  }

  /** Pending downloads must survive startup and profile deletion sweeps. */
  retained(): ExtensionConfig[] {
    const refs: ExtensionConfig[] = [];
    for (const [id, check] of this.checks) {
      if (check.staged) refs.push(this.candidate(id, check));
    }
    return refs;
  }

  start(): void {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => void this.check(), HOUR);
    this.timer.unref();
    void this.check();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  check(): Promise<void> {
    if (this.stopped || !this.opts.enabled()) return Promise.resolve();
    return (this.running ??= this.scan()
      .catch((error) => console.warn("[extensions] Update check failed", error))
      .finally(() => {
        this.running = undefined;
      }));
  }

  private async scan(): Promise<void> {
    const checkedAt = Date.now();
    const oldest = new Map<string, string>();
    for (const { ext } of this.opts.profiles.allExtensionRefs()) {
      if (ext.source !== "web-store" || !validId.test(ext.id)) continue;
      const version = validVersion.test(ext.version) ? ext.version : "0";
      if (!oldest.has(ext.id) || compareVersions(version, oldest.get(ext.id)!) < 0) {
        oldest.set(ext.id, version);
      }
    }
    let changed = false;
    for (const id of this.checks.keys()) {
      if (!oldest.has(id)) changed = this.checks.delete(id);
    }
    for (const [id, version] of oldest) {
      if (this.stopped || !this.opts.enabled()) break;
      const prior = this.checks.get(id);
      const cached =
        prior?.staged &&
        this.present(id, prior.version) &&
        compareVersions(prior.version, version) > 0
          ? prior
          : undefined;
      const current = cached?.version ?? version;
      const age = Date.now() - (prior?.checkedAt ?? 0);
      if (
        prior &&
        age >= 0 &&
        age < 24 * HOUR &&
        (cached || compareVersions(prior.version, version) <= 0)
      )
        continue;
      try {
        const update = await this.opts.download(id, current);
        if (this.stopped || !this.opts.enabled()) break;
        if (update) {
          if (
            update.id !== id ||
            update.source !== "web-store" ||
            update.scope !== "shared" ||
            !validVersion.test(update.version) ||
            compareVersions(update.version, current) <= 0
          ) {
            throw new Error("Unexpected update identity or version");
          }
          const dir = storeEntryDir(this.opts.storeRoot, id, update.version);
          const hash = await contentHashId(dir, "installed");
          this.checks.set(id, {
            checkedAt,
            version: update.version,
            staged: { name: update.name, hash },
          });
        } else {
          this.checks.set(id, { checkedAt, version: current, staged: cached?.staged });
        }
        changed = true;
      } catch (error) {
        // A failed request keeps any verified candidate and retries next hour.
        console.warn("[extensions] Cannot update", id, error);
      }
    }
    if (changed) {
      const temp = this.statePath + ".tmp";
      await writeFile(temp, JSON.stringify(Object.fromEntries(this.checks)), "utf8");
      await rename(temp, this.statePath);
    }
  }

  /** Runs after sync preparation, only when spawning a new Chromium process. */
  async prepare(
    profileId: string,
  ): Promise<{ extensions: ExtensionConfig[]; commit: () => void } | undefined> {
    if (this.stopped || !this.opts.enabled()) return;
    const ready = new Map<string, ExtensionConfig>();
    for (const ext of this.opts.profiles.get(profileId)?.extensions ?? []) {
      const check = this.checks.get(ext.id);
      if (
        ext.source !== "web-store" ||
        !check?.staged ||
        compareVersions(check.version, ext.version) <= 0
      )
        continue;
      try {
        const dir = storeEntryDir(this.opts.storeRoot, ext.id, check.version);
        if ((await contentHashId(dir, "installed")) !== check.staged.hash) {
          throw new Error("Staged extension contents changed");
        }
        ready.set(ext.id, this.candidate(ext.id, check));
      } catch (error) {
        if (this.checks.get(ext.id) === check) this.checks.delete(ext.id);
        console.warn("[extensions] Keeping installed version", ext.id, error);
      }
    }
    if (!ready.size || this.stopped || !this.opts.enabled()) return;
    // Re-read after I/O so edits, removals and toggles made meanwhile win.
    const fresh = this.opts.profiles.get(profileId)?.extensions;
    if (!fresh) return;
    const replace = (ext: ExtensionConfig) => {
      const update = ready.get(ext.id);
      return ext.source === "web-store" &&
        update &&
        compareVersions(update.version, ext.version) > 0
        ? { ...update, enabled: ext.enabled }
        : ext;
    };
    const extensions = fresh.map(replace);
    if (!extensions.some((ext, i) => ext !== fresh[i])) return;
    return {
      extensions,
      // Do not advance the profile if the browser fails to start. Preserve
      // concurrent profile edits while Chromium was connecting.
      commit: () => {
        const current = this.opts.profiles.get(profileId)?.extensions;
        if (!current) return;
        const next = current.map((ext) => {
          const old = fresh.find((item) => item.id === ext.id);
          return old?.version === ext.version && old.source === ext.source ? replace(ext) : ext;
        });
        if (next.some((ext, i) => ext !== current[i]))
          this.opts.profiles.update(profileId, { extensions: next });
      },
    };
  }
}
