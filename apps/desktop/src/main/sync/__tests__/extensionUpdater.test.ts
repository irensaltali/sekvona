import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ExtensionConfig, Profile } from "@multizen/types";
import { ExtensionUpdater } from "../../extensions/ExtensionUpdater.ts";

const id = "a".repeat(32);
const legacy: ExtensionConfig = {
  id,
  version: "1.9",
  name: "example",
  enabled: true,
  source: "web-store",
  scope: "profile",
  dir: "extensions/example",
};
const candidate: ExtensionConfig = { ...legacy, scope: "shared", dir: "", version: "1.10" };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "extension-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storeRoot = join(root, "store");
  const dir = join(storeRoot, id, candidate.version);
  await mkdir(dir, { recursive: true });
  const manifest = join(dir, "manifest.json");
  await writeFile(manifest, JSON.stringify({ version: candidate.version }));
  const rows: Record<string, ExtensionConfig[]> = {
    a: [legacy],
    b: [{ ...legacy, enabled: false, version: "1.8" }],
    newer: [{ ...candidate, version: "2.0" }],
    local: [
      { ...legacy, source: "folder" },
      { ...legacy, id: "b".repeat(32), source: "file" },
    ],
  };
  const calls: string[][] = [];
  const opts: ConstructorParameters<typeof ExtensionUpdater>[0] = {
    storeRoot,
    profiles: {
      allExtensionRefs: () =>
        Object.entries(rows).flatMap(([profileId, refs]) =>
          refs.map((ext) => ({ profileId, ext, dataDir: root })),
        ),
      get: (key) => ({ extensions: rows[key] }) as Profile,
      update: (key, patch) => {
        rows[key] = patch.extensions!;
        return { extensions: rows[key] } as Profile;
      },
    },
    enabled: () => true,
    download: async (key, version) => {
      calls.push([key, version]);
      return candidate;
    },
  };
  return { opts, rows, calls, manifest, state: join(root, "extension-updates.json") };
}

test("checks once for the oldest store version, persists staging and applies per launch", async (t) => {
  const { opts, calls, rows, state } = await fixture(t);
  const updater = new ExtensionUpdater(opts);
  await Promise.all([updater.check(), updater.check()]);
  assert.deepEqual(calls, [[id, "1.8"]]);
  assert.deepEqual(rows.a, [legacy]);
  const restarted = new ExtensionUpdater(opts);
  assert.deepEqual(restarted.retained(), [candidate]);
  await restarted.check();
  assert.equal(calls.length, 1);
  const launch = await restarted.prepare("a");
  assert.deepEqual(launch?.extensions, [candidate]);
  assert.deepEqual(rows.a, [legacy], "a failed launch leaves the old version selected");
  launch?.commit();
  assert.deepEqual(rows.a, [candidate]);
  assert.equal(rows.b![0]!.version, "1.8");
  const saved = JSON.parse(await readFile(state, "utf8"));
  saved[id].checkedAt -= 24 * 3600000;
  await writeFile(state, JSON.stringify(saved));
  opts.download = async (key, version) => {
    calls.push([key, version]);
    return null;
  };
  const tomorrow = new ExtensionUpdater(opts);
  await tomorrow.check();
  assert.deepEqual(calls[1], [id, "1.10"]);
  (await tomorrow.prepare("b"))?.commit();
  assert.deepEqual(rows.b, [{ ...candidate, enabled: false }]);
  (await tomorrow.prepare("newer"))?.commit();
  (await tomorrow.prepare("local"))?.commit();
  assert.equal(rows.newer![0]!.version, "2.0");
  assert.deepEqual(
    rows.local!.map((ext) => ext.version),
    ["1.9", "1.9"],
  );
});

test("failed, mismatched and modified updates leave installed references intact", async (t) => {
  const { opts, rows, manifest } = await fixture(t);
  const updater = new ExtensionUpdater(opts);
  const success = opts.download;
  opts.download = async () => {
    throw new Error("offline");
  };
  await updater.check();
  opts.download = async () => ({ ...candidate, id: "c".repeat(32) });
  await updater.check();
  opts.download = async () => ({ ...candidate, version: "1.1" });
  await updater.check();
  assert.deepEqual(updater.retained(), []);
  opts.download = success;
  await updater.check();
  assert.equal(updater.retained().length, 1);
  await writeFile(manifest, "{}");
  (await updater.prepare("a"))?.commit();
  assert.deepEqual(rows.a, [legacy]);
  assert.deepEqual(updater.retained(), []);
});

test("opt-out blocks both checks and activation, and removed entries stay removed", async (t) => {
  const { opts, rows, calls } = await fixture(t);
  const updater = new ExtensionUpdater(opts);
  opts.enabled = () => false;
  await updater.check();
  assert.equal(calls.length, 0);
  opts.enabled = () => true;
  await updater.check();
  opts.enabled = () => false;
  (await updater.prepare("a"))?.commit();
  assert.deepEqual(rows.a, [legacy]);
  opts.enabled = () => true;
  const pending = updater.prepare("a");
  rows.a = [];
  (await pending)?.commit();
  assert.deepEqual(rows.a, []);
  updater.stop();
  (await updater.prepare("b"))?.commit();
  assert.equal(rows.b![0]!.version, "1.8");
});
