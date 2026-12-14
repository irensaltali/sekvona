import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

type Entries = Record<string, string>;

export function needsLegacyVault(platform: string, legacyExists: boolean, currentExists: boolean): boolean {
  return platform === "darwin" && legacyExists && !currentExists;
}

function isEntries(value: unknown): value is Entries {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every(entry => typeof entry === "string");
}

function parseEntries(source: string): Entries {
  const vault = JSON.parse(source);
  if (vault?.version !== 1 || !isEntries(vault.entries)) throw new Error("Invalid credential vault");
  return vault.entries;
}

// Recover a complete missing set only. Never mix keys from different accounts.
export function canRecoverSync(legacyPath: string, destination: string, refs: string[]): boolean {
  const legacy = parseEntries(readFileSync(legacyPath, "utf8"));
  const current = parseEntries(readFileSync(destination, "utf8"));
  return hasMissingSyncSet(legacy, current, refs);
}

function hasMissingSyncSet(legacy: Entries, current: Entries, refs: string[]): boolean {
  return refs.length === 3 && new Set(refs).size === 3 &&
    refs.every(name => Object.hasOwn(legacy, name) && !Object.hasOwn(current, name));
}

export function sealEntries(
  entries: unknown, encrypt: (value: string) => Buffer, decrypt: (bytes: Buffer) => string,
): Entries {
  if (!isEntries(entries)) throw new Error("Invalid migration input");
  return Object.fromEntries(Object.entries(entries).map(([name, plain]) => {
    const bytes = encrypt(plain);
    if (decrypt(bytes) !== plain) throw new Error("Vault verification failed");
    return [name, bytes.toString("base64")];
  }));
}

export async function migrateVault(
  legacyPath: string, destination: string, decrypt: (bytes: Buffer) => string,
  seal: (entries: Entries) => Entries | Promise<Entries>,
  onStage?: (stage: string) => void,
  syncRefs?: string[],
): Promise<void> {
  onStage?.("reading the original vault");
  const source = readFileSync(legacyPath, "utf8");
  const legacy = parseEntries(source);
  const snapshot = syncRefs ? readFileSync(destination, "utf8") : undefined;
  const current = snapshot === undefined ? {} : parseEntries(snapshot);
  const names = syncRefs ?? Object.keys(legacy);
  if (syncRefs && !hasMissingSyncSet(legacy, current, syncRefs)) {
    throw new Error("Cloud Sync credentials changed before recovery");
  }
  onStage?.("decrypting with MultiZen Safe Storage");
  const plain = Object.fromEntries(names.map(name => {
    const encoded = legacy[name]!;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) throw new Error("Invalid legacy ciphertext");
    return [name, decrypt(bytes)];
  }));
  onStage?.("encrypting with Sekvona Safe Storage");
  const entries = await seal(plain);
  if (!isEntries(entries) || Object.keys(entries).length !== Object.keys(plain).length ||
      Object.keys(plain).some(name => !Object.hasOwn(entries, name))) throw new Error("Incomplete migration");

  onStage?.("saving the new vault");
  const payload = JSON.stringify({version: 1, entries: { ...current, ...entries }});
  const staging = destination + "." + randomUUID() + ".tmp";
  const fd = openSync(staging, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, payload);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (readFileSync(staging, "utf8") !== payload || readFileSync(legacyPath, "utf8") !== source) {
      throw new Error("Vault changed during migration");
    }
    if (snapshot !== undefined) {
      if (readFileSync(destination, "utf8") !== snapshot) throw new Error("Sekvona vault changed");
      renameSync(staging, destination);
      return;
    }
    linkSync(staging, destination);
  } finally {
    if (existsSync(staging)) unlinkSync(staging);
  }
}
