import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeExtensionId, unpackToStore } from "../../extensions/crxPipeline.ts";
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

test("automatic installs require a matching developer signature over the exact CRX3 ZIP", async t => {
  const dir = await mkdtemp(join(tmpdir(), "extension-signature-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "test.crx");
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = publicKey.export({ format: "der", type: "spki" });
  const expectedUpdateId = computeExtensionId({ key: key.toString("base64") });
  const hash = createHash("sha256").update(key).digest().subarray(0, 16);
  const signed = Buffer.concat([Buffer.from([10, 16]), hash]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(signed.length);
  // ZIP containing a single MV3 manifest.json with version 2.0.
  const zip = Buffer.from("UEsDBBQAAAAAAH2omF0JmkKzNwAAADcAAAANAAAAbWFuaWZlc3QuanNvbnsibWFuaWZlc3RfdmVyc2lvbiI6MywibmFtZSI6IkV4YW1wbGUiLCJ2ZXJzaW9uIjoiMi4wIn1QSwECFAMUAAAAAAB9qJhdCZpCszcAAAA3AAAADQAAAAAAAAAAAAAAgAEAAAAAbWFuaWZlc3QuanNvblBLBQYAAAAAAQABADsAAABiAAAAAAA=", "base64");
  const signature = sign("sha256", Buffer.concat([
    Buffer.from("CRX3 SignedData\0"), size, signed, zip,
  ]), privateKey);
  const proof = Buffer.concat([Buffer.from([10, key.length]), key,
    Buffer.from([18, signature.length]), signature]);
  // ECDSA proof (field 3) and signed header (field 10000).
  const header = Buffer.concat([Buffer.from([26, proof.length | 128, 1]), proof,
    Buffer.from([130, 241, 4, signed.length]), signed]);
  const prefix = Buffer.alloc(12);
  prefix.write("Cr24");
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(header.length, 8);
  const crx = Buffer.concat([prefix, header, zip]);
  const input = { source, storeRoot: join(dir, "store"), expectedUpdateId, origin: "web-store" } as const;
  await writeFile(source, crx);
  assert.equal((await unpackToStore(input)).id, expectedUpdateId);
  await assert.rejects(unpackToStore({ ...input, expectedUpdateId: "b".repeat(32) }), /signer mismatch/);
  crx.writeUInt8(1, crx.length - 1);
  await writeFile(source, crx);
  await assert.rejects(unpackToStore(input), /signature/);
});
