import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canRecoverSync, migrateVault, needsLegacyVault, sealEntries } from "../vaultMigration.ts";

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

test("recover only a missing sync set alongside existing gateway entries", async t => {
  const dir = mkdtempSync(join(tmpdir(), "sekvona-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = join(dir, "old");
  const current = join(dir, "current");
  const refs = ["password", "id", "secret"];
  const vault = (entries: Record<string, string>) => JSON.stringify({ version: 1, entries });
  const sync = Object.fromEntries(refs.map(name => [name, Buffer.from(name).toString("base64")]));
  const source = vault({ ...sync, gateway: "must-never-decrypt" });
  writeFileSync(old, source);
  writeFileSync(current, vault({ gateway: "current-key" }));
  assert.equal(canRecoverSync(old, current, refs), true);
  assert.equal(canRecoverSync(old, current, ["password", "id", "missing"]), false);
  const recover = (duringSeal?: () => void) => migrateVault(old, current, bytes => bytes.toString(),
    entries => {
      assert.deepEqual(Object.keys(entries), refs);
      duringSeal?.();
      return sealEntries(entries, value => Buffer.from("new-" + value), bytes => bytes.toString().slice(4));
    }, undefined, refs);

  const changed = vault({ gateway: "updated-key" });
  await assert.rejects(recover(() => writeFileSync(current, changed)), /vault changed/);
  assert.equal(readFileSync(current, "utf8"), changed);
  await recover();
  const { entries } = JSON.parse(readFileSync(current, "utf8"));
  assert.equal(entries.gateway, "updated-key");
  for (const name of refs) assert.equal(Buffer.from(entries[name], "base64").toString(), "new-" + name);
  assert.equal(readFileSync(old, "utf8"), source);
  assert.equal(canRecoverSync(old, current, refs), false);
  const partial = vault({ id: "already-set" });
  writeFileSync(current, partial);
  assert.equal(canRecoverSync(old, current, refs), false);
  await assert.rejects(recover());
  assert.equal(readFileSync(current, "utf8"), partial);
});
