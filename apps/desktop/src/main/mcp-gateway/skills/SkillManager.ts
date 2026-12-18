import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  digest,
  githubBundle,
  repoInfo,
  metadata,
  readBundle,
  safePart,
  type Bundle,
} from "./sources.ts";
import {
  skillDirectories,
  type Placement,
  type Skill,
  type SkillCommand,
  type SkillsView,
  type Target,
} from "./types.ts";

const day = 86400000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const same = (a: Target, b: Target) => a.directory === b.directory && a.agent === b.agent;
const stat = (p: string) =>
  fs.lstat(p).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
async function parent(t: Target, create: boolean) {
  if (!Object.hasOwn(skillDirectories, t.agent) || (await fs.realpath(t.directory)) !== t.directory)
    throw Error("Workspace path has changed.");
  let p = t.directory;
  for (const part of [skillDirectories[t.agent], "skills"]) {
    p = path.join(p, part);
    if (create)
      await fs.mkdir(p).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    const s = await stat(p);
    if (s && !s.isDirectory()) throw Error("Skill directory is linked or unavailable.");
  }
  return p;
}
// Personal entries are display-only. Never pass them to adoption or reconciliation.
async function personalEntries(config: string) {
  const entries: NonNullable<SkillsView["claudePersonal"]> = [];
  async function scan(directory: string, kind: "skill" | "command", prefix = "") {
    const children = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const child of children) {
      if (child.name.startsWith(".")) continue;
      const location = path.join(directory, child.name);
      if (kind === "command" && child.isDirectory()) {
        await scan(location, kind, prefix + child.name + "/");
        continue;
      }
      if (kind === "command" && !child.name.endsWith(".md")) continue;
      const file = kind === "skill" ? path.join(location, "SKILL.md") : location;
      if ((await fs.stat(file).catch(() => undefined))?.isFile())
        entries.push({
          kind,
          path: file,
          name: kind === "skill" ? child.name : prefix + child.name.slice(0, -3),
        });
    }
  }
  await scan(path.join(config, "skills"), "skill");
  await scan(path.join(config, "commands"), "command");
  return entries;
}

export class SkillManager {
  private queue: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  constructor(
    private root: string,
    private targets: (id: string) => Target[],
    private discovery = targets,
    private claudeConfig?: string,
  ) {}
  private serial<T>(fn: () => Promise<T>) {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => {});
    return next;
  }
  private store(id: string) {
    return path.join(this.root, safePart(id) + ".json");
  }
  private async read(id: string): Promise<Skill[]> {
    const p = this.store(id);
    return (await stat(p)) ? JSON.parse(await fs.readFile(p, "utf8")) : [];
  }
  private async save(id: string, skills: Skill[]) {
    await fs.mkdir(this.root, { recursive: true });
    const dest = this.store(id),
      tmp = dest + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(skills), { mode: 0o600 });
    await fs.rename(tmp, dest);
  }
  private async cache(files: Bundle) {
    metadata(files);
    const hash = digest(files),
      dir = path.join(this.root, "packages");
    await fs.mkdir(dir, { recursive: true });
    const dest = path.join(dir, hash),
      tmp = dest + ".tmp";
    if (await stat(dest)) return hash;
    await fs.writeFile(tmp, JSON.stringify(files), { mode: 0o600 });
    await fs.rename(tmp, dest);
    return hash;
  }
  private async apply(skill: Skill, t: Placement, persist: () => Promise<void>) {
    const want = skill.enabled && t.selected;
    if (!want && !t.installed && !t.writing) return;
    if (!want && !(await stat(t.directory))) {
      delete t.installed;
      delete t.writing;
      return;
    }
    const base = await parent(t, want);
    const dest = path.join(base, safePart(skill.folder ?? skill.name));
    const backup = path.join(path.dirname(base), ".sekvona-" + skill.id + "-previous");
    // Recover an interrupted directory swap before checking ownership.
    if ((await stat(backup)) && !(await stat(dest))) {
      if (!t.installed || digest(await readBundle(backup)) !== t.installed)
        throw Error("Conflict: unexpected backup directory.");
      await fs.rename(backup, dest);
    }
    const current = await stat(dest);
    if (current && !current.isDirectory())
      throw Error("Conflict: target is not a regular directory.");

    const observed = current ? digest(await readBundle(dest)) : undefined;
    if (current && observed !== t.installed && observed !== t.writing)
      throw Error("Conflict: target has local changes.");
    if (await stat(backup)) {
      if (!t.installed || digest(await readBundle(backup)) !== t.installed)
        throw Error("Conflict: previous installation has local changes.");
      await fs.rm(backup, { recursive: true });
    }
    if (want && observed === skill.version) {
      t.installed = skill.version;
      delete t.writing;
      return;
    }
    let stage: string | undefined;
    try {
      if (want) {
        stage = await fs.mkdtemp(path.join(path.dirname(base), ".sekvona-stage-"));
        const files: Bundle = JSON.parse(
          await fs.readFile(path.join(this.root, "packages", skill.version), "utf8"),
        );
        if (digest(files) !== skill.version) throw Error("Cached skill is damaged.");
        for (const file of files) {
          const p = path.join(stage, ...file.path.split("/").map(safePart));
          await fs.mkdir(path.dirname(p), { recursive: true });
          await fs.writeFile(p, Buffer.from(file.data, "base64"), {
            flag: "wx",
            mode: file.executable ? 0o755 : 0o644,
          });
        }
      }
      if (current) {
        await fs.rename(dest, backup);
        if (digest(await readBundle(backup)) !== observed)
          throw Error("Conflict: target changed during installation.");
      }
      if (stage) {
        t.writing = skill.version;
        await persist();
        if (await stat(dest)) throw Error("Conflict: target appeared during installation.");
        await fs.rename(stage, dest);
        stage = undefined;
      }
      t.installed = want ? skill.version : undefined;
    } catch (e) {
      if (stage) delete t.writing;
      if ((await stat(backup)) && !(await stat(dest))) await fs.rename(backup, dest);
      throw e;
    } finally {
      if (stage) await fs.rm(stage, { recursive: true, force: true });
    }
    if (current) await fs.rm(backup, { recursive: true });
    delete t.writing;
  }
  private async reconcile(id: string, skills: Skill[]) {
    for (const s of skills)
      for (const t of s.targets) {
        try {
          await this.apply(s, t, () => this.save(id, skills));
          delete t.error;
        } catch (e) {
          t.error = message(e);
        }
        await this.save(id, skills);
      }
  }
  private async collectPackages() {
    const dir = path.join(this.root, "packages");
    if (!(await stat(dir))) return;
    const live = new Set<string | undefined>();
    for (const file of await fs.readdir(this.root)) {
      if (!file.endsWith(".json")) continue;
      for (const skill of await this.read(file.slice(0, -5))) {
        live.add(skill.version);
        live.add(skill.pending);
        for (const t of skill.targets) {
          live.add(t.installed);
          live.add(t.writing);
        }
      }
    }
    for (const hash of await fs.readdir(dir))
      if (/^[0-9a-f]{64}$/.test(hash) && !live.has(hash)) await fs.unlink(path.join(dir, hash));
  }
  private async check(s: Skill) {
    if (!s.github && !s.local) return;
    s.checked = Date.now();
    try {
      if (s.github)
        s.stars = (await repoInfo(s.github.repo).catch(() => undefined))?.stars ?? s.stars;
      const snapshot = s.github
        ? await githubBundle(s.github)
        : { files: await readBundle(s.local!), revision: undefined };
      if (metadata(snapshot.files).name !== s.name) throw Error("Source skill name changed.");
      const hash = await this.cache(snapshot.files);
      s.pending = hash === s.version ? undefined : hash;
      s.pendingRevision = snapshot.revision;
      if (s.automatic && s.pending) this.update(s);
      delete s.error;
    } catch (e) {
      s.error = message(e);
    }
  }
  private update(s: Skill) {
    if (s.pending) {
      s.version = s.pending;
      s.revision = s.pendingRevision;
      delete s.pending;
      delete s.pendingRevision;
    }
  }
  start() {
    const tick = () =>
      this.serial(async () => {
        if (!(await stat(this.root))) return;
        for (const file of await fs.readdir(this.root))
          if (file.endsWith(".json")) {
            const id = file.slice(0, -5),
              skills = await this.read(id);
            for (const s of skills) if (Date.now() - (s.checked ?? 0) >= day) await this.check(s);
            await this.save(id, skills);
            await this.reconcile(id, skills);
          }
        await this.collectPackages();
      }).catch((e) => console.warn("Skill refresh failed:", message(e)));
    void tick();
    this.timer = setInterval(() => void tick(), day);
    this.timer.unref();
  }
  async stop() {
    clearInterval(this.timer);
    await this.queue;
  }
  cleanup(id: string, keep: (t: Target) => boolean, forget = false) {
    return this.serial(async () => {
      const skills = await this.read(id);
      if (!skills.length) return;
      for (const s of skills)
        for (const t of s.targets.filter((t) => !keep(t))) {
          t.selected = false;
          await this.apply(s, t, () => this.save(id, skills));
          s.targets = s.targets.filter((p) => p !== t);
          await this.save(id, skills);
        }
      if (forget) {
        await fs.rm(this.store(id), { force: true });
        await this.collectPackages();
      }
    });
  }
  command(id: string, c: SkillCommand) {
    return this.serial(async (): Promise<SkillsView> => {
      let skills = await this.read(id);
      const allowed = this.targets(id);
      const discovery = this.discovery(id);
      if (c.op === "import" || c.op === "github") {
        const adopted =
          c.op === "import" && c.adopt ? discovery.find((t) => same(t, c.adopt!)) : undefined;
        if (c.op === "import" && c.adopt && !adopted) throw Error("Unknown skill target.");
        const requested = c.targets ?? [];
        if (requested.some((target) => !allowed.some((t) => same(t, target))))
          throw Error("Unknown skill target.");
        const snapshot =
          c.op === "github"
            ? await githubBundle(c.source)
            : { files: await readBundle(await fs.realpath(c.path)), revision: undefined };
        const meta = metadata(snapshot.files),
          version = await this.cache(snapshot.files);
        const folder = c.op === "import" && adopted ? safePart(path.basename(c.path)) : meta.name;
        const existing = skills.find(
          (s) => (s.folder ?? s.name) === folder && s.version === version && s.name === meta.name,
        );
        if (!adopted && skills.some((s) => s.name === meta.name && !s.targets.length))
          throw Error("A skill with this name is already managed.");
        if (adopted && (await stat(this.root))) {
          for (const f of await fs.readdir(this.root))
            if (f.endsWith(".json")) {
              const others = await this.read(f.slice(0, -5));
              if (
                others.some(
                  (s) =>
                    (s.folder ?? s.name) === folder &&
                    s.targets.some((t) => same(t, adopted) && (t.installed || t.writing)),
                )
              )
                throw Error("Another project manages this target.");
            }
        }
        if (
          c.op === "import" &&
          adopted &&
          path.join(await parent(adopted, false), folder) !== (await fs.realpath(c.path))
        )
          throw Error("Select a real skill directory inside the workspace.");
        const s: Skill = {
          ...meta,
          folder,
          id: randomUUID(),
          version,
          enabled: c.op !== "import" || !c.disable,
          automatic: false,
          checked: Date.now(),
          targets: adopted
            ? [{ ...adopted, selected: true, installed: version }]
            : allowed
                .filter((t) => requested.some((target) => same(t, target)))
                .map((t) => ({ ...t, selected: true })),
        };
        if (c.op === "github") {
          s.github = c.source;
          s.revision = snapshot.revision;
          s.installs = c.installs;
          s.stars = (await repoInfo(c.source.repo).catch(() => undefined))?.stars;
        } else if (!adopted) s.local = await fs.realpath(c.path);
        if (
          s.enabled &&
          existing &&
          adopted &&
          existing.enabled &&
          !existing.targets.some((t) => same(t, adopted))
        )
          existing.targets = [...existing.targets.filter((t) => !same(t, adopted!)), ...s.targets];
        else skills.push(s);
      } else if (c.op === "check") {
        for (const s of skills) await this.check(s);
      } else if ("id" in c) {
        const s = skills.find((s) => s.id === c.id);
        if (!s) throw Error("Unknown skill.");
        if (c.op === "link") {
          const local = await fs.realpath(c.path);
          const files = await readBundle(local);
          if (
            metadata(files).name !== s.name ||
            s.targets.some(
              (t) =>
                path.join(t.directory, skillDirectories[t.agent], "skills", s.folder ?? s.name) ===
                local,
            )
          )
            throw Error("Choose a separate source folder with the same skill name.");
          s.local = local;
          delete s.github;
          await this.check(s);
        } else if (c.op === "target") {
          if (![...allowed, ...s.targets].some((t) => same(t, c.target)))
            throw Error("Unknown target.");
          let t = s.targets.find((t) => same(t, c.target));
          if (!t) {
            t = { directory: c.target.directory, agent: c.target.agent, selected: false };
            s.targets.push(t);
          }
          t.selected = c.selected;
        } else if (c.op === "set") {
          if (c.enabled !== undefined) s.enabled = c.enabled;
          if (c.automatic !== undefined) {
            s.automatic = c.automatic;
            if (s.automatic) this.update(s);
          }
        } else if (c.op === "update") this.update(s);
        else if (c.op === "remove") s.enabled = false;
      }
      if (c.op !== "list") {
        await this.save(id, skills);
        await this.reconcile(id, skills);
        if (c.op === "remove") {
          if (skills.find((s) => s.id === c.id)?.targets.some((t) => t.error))
            throw Error("Resolve target conflicts before removing this skill.");
          skills = skills.filter((s) => s.id !== c.id);
          await this.save(id, skills);
          await this.collectPackages();
        }
      }
      const unmanaged: SkillsView["unmanaged"] = [];
      for (const t of discovery) {
        if (!(await stat(t.directory))) continue;
        const entries = await parent(t, false)
          .then((base) => fs.readdir(base, { withFileTypes: true }))
          .catch(() => []);
        const base = path.join(t.directory, skillDirectories[t.agent], "skills");
        for (const e of entries)
          if (
            e.isDirectory() &&
            !e.name.startsWith(".") &&
            !skills.some(
              (s) =>
                (s.folder ?? s.name) === e.name && s.targets.some((p) => p.installed && same(t, p)),
            ) &&
            (await stat(path.join(base, e.name, "SKILL.md")))?.isFile()
          )
            unmanaged.push({ ...t, name: e.name });
      }
      return {
        skills,
        unmanaged,
        claudePersonal: this.claudeConfig ? await personalEntries(this.claudeConfig) : [],
      };
    });
  }
}
