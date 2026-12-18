import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillManager } from "../skills/SkillManager.ts";
import { skillDirectories, type SkillAgent } from "../skills/types.ts";
import { githubBundle, inspectRepo, searchCatalog } from "../skills/sources.ts";

test("projects retain selections, apply manual and automatic updates and preserve edited targets", async (t) => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-test-")));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, "source");
  await fs.mkdir(source);
  const manifest = "---\nname: reviews\ndescription: Review code\n---\n";
  const original = manifest + "one";
  await fs.writeFile(path.join(source, "SKILL.md"), original);
  const agents = Object.keys(skillDirectories) as SkillAgent[];
  const targets = agents.map((agent, i) => ({
    agent,
    directory: path.join(tmp, "workspace" + (i % 2)),
  }));
  for (const target of targets) await fs.mkdir(target.directory, { recursive: true });
  const manager = new SkillManager(path.join(tmp, "store"), () => targets);
  const cmd = manager.command.bind(manager, "project");
  const skill = (await cmd({ op: "import", path: source })).skills[0]!;
  const id = skill.id;
  for (const target of targets) await cmd({ op: "target", target, id, selected: true });
  const destinations = targets.map((t) =>
    path.join(t.directory, skillDirectories[t.agent], "skills", "reviews", "SKILL.md"),
  );
  for (const p of destinations) assert.equal(await fs.readFile(p, "utf8"), original);
  await cmd({ op: "target", id, target: targets[0]!, selected: false });
  await cmd({ op: "set", id, enabled: false });
  await cmd({ op: "set", id, enabled: true });
  await assert.rejects(fs.access(destinations[0]!));
  await fs.writeFile(path.join(source, "SKILL.md"), manifest + "two");
  assert.ok((await cmd({ op: "check" })).skills[0]?.pending);
  assert.equal(await fs.readFile(destinations[1]!, "utf8"), original);
  await cmd({ op: "update", id });
  await cmd({ op: "set", id, automatic: true });
  await fs.writeFile(destinations[1]!, "local edit");
  await fs.writeFile(path.join(source, "SKILL.md"), manifest + "three");
  const result = await cmd({ op: "check" });
  assert.match(result.skills[0]!.targets[1]!.error!, /Conflict/);
  assert.equal(await fs.readFile(destinations[1]!, "utf8"), "local edit");
  assert.equal(await fs.readFile(destinations[2]!, "utf8"), manifest + "three");
  await fs.writeFile(destinations[1]!, manifest + "two");
  await cmd({ op: "retry", id });
  await cmd({ op: "target", id, target: targets[0]!, selected: true });
  for (const p of destinations) assert.equal(await fs.readFile(p, "utf8"), manifest + "three");
  await manager.cleanup("project", () => false, true);
  for (const p of destinations) await assert.rejects(fs.access(p));
});

test("adopted local skill can be restored without an external source", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-adopt-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = { directory, agent: "codex" as const };
  const folder = path.join(directory, ".agents", "skills", "reviews");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "SKILL.md"), "---\nname: reviews\n---\n");
  const manager = new SkillManager(path.join(directory, "state"), () => [target]);
  const cmd = manager.command.bind(manager, "one");
  assert.equal((await cmd({ op: "list" })).unmanaged[0]?.name, "reviews");
  const id = (await cmd({ op: "import", path: folder, adopt: target })).skills[0]!.id;
  await assert.rejects(
    manager.command("two", { op: "import", path: folder, adopt: target }),
    /Another project/,
  );
  await cmd({ op: "set", id, enabled: false });
  await assert.rejects(fs.access(folder));
  await cmd({ op: "set", id, enabled: true });
  await fs.access(path.join(folder, "SKILL.md"));
});

test("catalog metrics and multi-skill GitHub repositories use the selected subdirectory", async (t) => {
  const tree = ["a/SKILL.md", "b/SKILL.md", "b/examples/one"].map((path) => ({
    path,
    type: "blob",
    mode: "100644",
    size: 10,
  }));
  const revision = "a".repeat(40);
  t.mock.method(globalThis, "fetch", async (input: URL | string) => {
    const url = String(input);
    if (url === "https://raw.githubusercontent.com/foo/bar/main/b/SKILL.md")
      return new Response("Skill B");
    if (url.includes("raw.githubusercontent")) return new Response("content");
    const body = url.includes("api/search")
      ? { skills: [{ source: "foo/bar", skillId: "b", installs: 12 }] }
      : url.includes("git/trees")
        ? { tree }
        : url.includes("commits")
          ? { sha: revision }
          : { default_branch: "main", stargazers_count: 4 };
    return Response.json(body);
  });
  const catalog = await searchCatalog("b");
  assert.equal(catalog[0]?.rating, undefined);
  const repo = await inspectRepo("https://github.com/foo/bar");
  assert.equal(repo.stars, 4);
  assert.equal(repo.sources.length, 2);
  const inspected = await inspectRepo("foo/bar", "b");
  assert.ok("preview" in inspected && inspected.preview === "Skill B");
  const bundle = await githubBundle(repo.sources[1]!);
  assert.deepEqual(
    bundle.files.map((f) => f.path),
    ["SKILL.md", "examples/one"],
  );
});

test("retry recovers an interrupted update from the previous installation", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-retry-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = { directory, agent: "codex" as const };
  const store = path.join(directory, "state");
  const source = path.join(directory, "src");
  const folder = path.join(directory, ".agents", "skills", "reviews");
  await fs.mkdir(source);
  const manifest = "---\nname: reviews\n---\n";
  await fs.writeFile(path.join(source, "SKILL.md"), manifest);
  const manager = new SkillManager(store, () => [target]);
  const skill = (await manager.command("one", { op: "import", path: source })).skills[0]!;
  await manager.command("one", { op: "target", id: skill.id, target, selected: true });
  await fs.writeFile(path.join(source, "SKILL.md"), manifest + "updated");
  await manager.command("one", { op: "check" });
  await fs.rename(folder, path.join(directory, ".agents", ".sekvona-" + skill.id + "-previous"));
  const restarted = new SkillManager(store, () => [target]);
  const result = await restarted.command("one", { op: "update", id: skill.id });
  assert.equal(result.skills[0]!.targets[0]?.error, undefined);
  assert.equal(await fs.readFile(path.join(folder, "SKILL.md"), "utf8"), manifest + "updated");
});

test("discovers externally installed skills without MCP agent selection and can toggle different copies", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-discover-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = { directory, agent: "codex" as const };
  const manager = new SkillManager(
    path.join(directory, "state"),
    () => [],
    () => [target],
  );
  const command = manager.command.bind(manager, "project");
  assert.deepEqual((await command({ op: "list" })).unmanaged, []);
  for (const name of ["first", "second"]) {
    const folder = path.join(directory, ".agents", "skills", name);
    const content = "---\nname: reviews\n---\n" + name;
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "SKILL.md"), content);
    assert.ok((await command({ op: "list" })).unmanaged.some((skill) => skill.name === name));
    const view = await command({ op: "import", path: folder, adopt: target, disable: true });
    await assert.rejects(fs.access(folder));
    const skill = view.skills.find((skill) => skill.folder === name)!;
    await command({ op: "set", id: skill.id, enabled: true });
    assert.equal(await fs.readFile(path.join(folder, "SKILL.md"), "utf8"), content);
  }
});

test("Claude personal entries stay read-only and new skills install only in requested workspaces", async (t) => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "claude-skills-")));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const config = path.join(tmp, "personal");
  const source = path.join(tmp, "source");
  const target = { agent: "claude-code" as const, directory: path.join(tmp, "work") };
  const manifest = "---\nname: reviews\ndescription: Review code\n---\n";
  for (const dir of [
    source,
    target.directory,
    path.join(config, "skills"),
    path.join(config, "commands"),
  ])
    await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(source, "SKILL.md"), manifest);
  await fs.symlink(source, path.join(config, "skills", "reviews"), "dir");
  await fs.writeFile(path.join(config, "commands", "deploy.md"), "deploy");
  const manager = new SkillManager(path.join(tmp, "store"), () => [target], undefined, config);
  const cmd = manager.command.bind(manager, "project");
  const view = await cmd({ op: "list" });
  assert.deepEqual(
    view.claudePersonal?.map((e) => [e.kind, e.name]),
    [
      ["skill", "reviews"],
      ["command", "deploy"],
    ],
  );
  assert.deepEqual(view.unmanaged, []);
  await assert.rejects(
    cmd({ op: "import", path: source, targets: [{ ...target, directory: tmp }] }),
    /Unknown skill target/,
  );
  const added = await cmd({ op: "import", path: source, targets: [target] });
  const file = path.join(target.directory, ".claude", "skills", "reviews", "SKILL.md");
  assert.equal(await fs.readFile(file, "utf8"), manifest);
  await cmd({ op: "remove", id: added.skills[0]!.id });
  await assert.rejects(fs.access(file));
  assert.equal(
    await fs.readFile(path.join(config, "skills", "reviews", "SKILL.md"), "utf8"),
    manifest,
  );
});
