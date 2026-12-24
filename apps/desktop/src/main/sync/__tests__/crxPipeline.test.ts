import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unpackToStore } from "../../extensions/crxPipeline.ts";
import { storeEntryDir } from "../../extensions/extensionStore.ts";

test("Web Store reinstall tolerates missing verification metadata but rejects changed code", async t => {
  const dir = await mkdtemp(join(tmpdir(), "extension-reinstall-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "source");
  const storeRoot = join(dir, "store");
  const input = { source, storeRoot, origin: "web-store" } as const;
  await mkdir(join(source, "_metadata"), { recursive: true });
  const manifest = { manifest_version: 3, name: "Example", version: "1.0", key: "YWJj" };
  await writeFile(join(source, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(source, "worker.js"), "const version = 1;");
  await writeFile(join(source, "_metadata", "verified_contents.json"), "{}");

  const installed = await unpackToStore(input);
  const stored = storeEntryDir(storeRoot, installed.id, installed.version);
  await rm(join(stored, "_metadata"), { recursive: true });
  assert.deepEqual(await unpackToStore(input), installed);
  await assert.rejects(unpackToStore({ ...input, origin: "folder" }), /collision/);

  await writeFile(join(source, "worker.js"), "const version = 2;");
  await assert.rejects(unpackToStore(input), /collision/);
});

test("Web Store reinstall ignores only Chromium's cached ruleset indexes", async t => {
  const dir = await mkdtemp(join(tmpdir(), "extension-rulesets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "source");
  const storeRoot = join(dir, "store");
  const input = { source, storeRoot, origin: "web-store" } as const;
  await mkdir(source);
  const manifest = { manifest_version: 3, name: "Example", version: "1.0", key: "YWJj" };
  await writeFile(join(source, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(source, "rules_1.json"), "[]");
  const installed = await unpackToStore(input);
  const stored = storeEntryDir(storeRoot, installed.id, installed.version);
  const cache = join(stored, "_metadata", "generated_indexed_rulesets");
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, "_ruleset1"), "index");
  assert.deepEqual(await unpackToStore(input), installed);
  await assert.rejects(unpackToStore({ ...input, origin: "folder" }), /collision/);

  await writeFile(join(cache, "_ruleset1.js"), "unexpected");
  await assert.rejects(unpackToStore(input), /collision/);
  await rm(join(cache, "_ruleset1.js"));
  await writeFile(join(source, "rules_1.json"), '[{"id":1}]');
  await assert.rejects(unpackToStore(input), /collision/);
});
