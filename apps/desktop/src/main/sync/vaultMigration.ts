import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

type Entries = Record<string, string>;

export function needsLegacyVault(platform: string, version: string, legacyExists: boolean, migrated: boolean): boolean {
  return platform === "darwin" && version === "0.5.5" && legacyExists && !migrated;
}

function isEntries(value: unknown): value is Entries {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every(entry => typeof entry === "string");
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
): Promise<void> {
  onStage?.("reading the original vault");
  const source = readFileSync(legacyPath, "utf8");
  const vault = JSON.parse(source);
  if (vault?.version !== 1 || !isEntries(vault.entries)) throw new Error("Invalid legacy vault");
  onStage?.("decrypting with MultiZen Safe Storage");
  const plain = Object.fromEntries(Object.entries(vault.entries as Entries).map(([name, encoded]) => {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) throw new Error("Invalid legacy ciphertext");
    return [name, decrypt(bytes)];
  }));
  onStage?.("encrypting with Sekvona Safe Storage");
  const entries = await seal(plain);
  if (!isEntries(entries) || Object.keys(entries).length !== Object.keys(plain).length ||
      Object.keys(plain).some(name => !Object.hasOwn(entries, name))) throw new Error("Incomplete migration");

  onStage?.("saving the new vault");
  const payload = JSON.stringify({version: 1, entries});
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
    // Publish only a complete file. An existing Sekvona vault always wins.
    linkSync(staging, destination);
  } finally {
    unlinkSync(staging);
  }
}
