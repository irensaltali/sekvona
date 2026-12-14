import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateVault, needsLegacyVault, sealEntries } from "../vaultMigration.ts";

test("Mac upgrades recover legacy credentials only when the current vault is absent", () => {
  assert.equal(needsLegacyVault("darwin", true, false), true);
  assert.equal(needsLegacyVault("darwin", true, true), false);
  assert.equal(needsLegacyVault("darwin", false, false), false);
  assert.equal(needsLegacyVault("linux", true, false), false);
  assert.equal(needsLegacyVault("win32", true, false), false);
});

test("commits only a fully verified vault and preserves the source for retry", async t => {
  const dir = mkdtempSync(join(tmpdir(), "sekvona-migration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = join(dir, "old"), current = join(dir, "current");
  const original = JSON.stringify({version: 1, entries: {s3: Buffer.from("old-key").toString("base64")}});
  writeFileSync(old, original);
  const plain = "sample-value";
  const decrypt = (buf: Buffer) => { assert.equal(buf.toString(), "old-key"); return plain; };
  const encode = (value: string) => Buffer.from(value.split("").reverse().join(""));
  const decode = (buf: Buffer) => buf.toString().split("").reverse().join("");
  await assert.rejects(() => migrateVault(old, current, () => { throw Error("denied"); }, () => ({})));
  await assert.rejects(() => migrateVault(old, current, decrypt, vals => sealEntries(vals, encode, () => "")));
  assert.equal(existsSync(current), false);
  writeFileSync(old, "{}");
  await assert.rejects(() => migrateVault(old, current, decrypt, () => ({})));
  assert.equal(existsSync(current), false);
  writeFileSync(old, original);
  await migrateVault(old, current, decrypt, async vals => sealEntries(vals, encode, decode));
  assert.equal(readFileSync(old, "utf8"), original);
  const data = readFileSync(current, "utf8");
  assert.ok(!data.includes(plain));
  assert.equal(decode(Buffer.from(JSON.parse(data).entries.s3, "base64")), plain);
  assert.equal(statSync(current).mode & 0o777, 0o600);
  await assert.rejects(() => migrateVault(old, current, decrypt, () => ({s3: "different"})));
  assert.equal(readFileSync(current, "utf8"), data);
});
