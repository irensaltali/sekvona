import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, renameSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { collectRelease } from './collect-release.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sekvona-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'input'), output = join(root, 'output');
  for (const [platform, arch, extensions, feed] of [
    ['mac', 'arm64', ['zip', 'dmg'], 'latest-mac.yml'],
    ['mac', 'x64', ['zip', 'dmg'], 'latest-mac.yml'],
    ['win', 'x64', ['exe'], 'latest.yml'],
    ['linux', 'x64', ['AppImage'], 'latest-linux.yml'],
  ]) {
    const dir = join(input, `release-${platform}-${arch}`);
    mkdirSync(dir, { recursive: true });
    const files = extensions.map(ext => {
      const url = `Sekvona-${platform}-${arch}.${ext}`;
      const bytes = Buffer.from(url);
      writeFileSync(join(dir, url), bytes);
      return { url, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') };
    });
    writeFileSync(join(dir, feed), stringify({ version: '0.4.3', files }));
  }
  return { input, output };
}
test('combines both Mac architectures and verifies all update checksums', t => {
  const { input, output } = fixture(t);
  assert.deepEqual(collectRelease(input, output, '0.4.3'), { assets: 6, feeds: 3 });
  const feed = parse(readFileSync(join(output, 'latest-mac.yml'), 'utf8'));
  assert.equal(feed.files.length, 4);
  assert.ok(feed.files.some(f => f.url.endsWith('arm64.zip')));
  assert.ok(feed.files.some(f => f.url.endsWith('x64.zip')));
  assert.equal(readFileSync(join(output, 'SHA256SUMS'), 'utf8').trim().split('\n').length, 6);
});
test('rejects an installer with an obsolete product name', t => {
  const { input, output } = fixture(t);
  writeFileSync(join(input, 'release-mac-arm64/MultiZen-mac-arm64.dmg'), 'duplicate');
  assert.throws(() => collectRelease(input, output, '0.4.3'), /Unexpected release asset name/);
});
test('explains the required casing when a builder emits a lowercase product name', t => {
  const { input, output } = fixture(t);
  const dir = join(input, 'release-mac-arm64');
  renameSync(join(dir, 'Sekvona-mac-arm64.dmg'), join(dir, 'sekvona-mac-arm64.dmg'));
  assert.throws(() => collectRelease(input, output, '0.4.3'),
    /sekvona-mac-arm64\.dmg.*Sekvona-.*electron-builder/);
});
test('refuses a mismatched version', t => {
  const { input, output } = fixture(t);
  assert.throws(() => collectRelease(input, output, '0.4.4'), /Invalid version/);
});
test('refuses corrupted downloads', t => {
  const { input, output } = fixture(t);
  writeFileSync(join(input, 'release-mac-arm64/Sekvona-mac-arm64.zip'), 'corrupt');
  assert.throws(() => collectRelease(input, output, '0.4.3'), /checksum/);
});
test('refuses a missing architecture', t => {
  const { input, output } = fixture(t);
  rmSync(join(input, 'release-mac-x64'), { recursive: true });
  assert.throws(() => collectRelease(input, output, '0.4.3'), /Missing Mac x64/);
});

test('publishes signed DMGs alongside a ZIP-only macOS update feed', t => {
  const { input, output } = fixture(t);
  for (const arch of ['arm64', 'x64']) {
    const dir = join(input, `release-mac-${arch}`);
    const feedPath = join(dir, 'latest-mac.yml');
    const feed = parse(readFileSync(feedPath, 'utf8'));
    feed.files = feed.files.filter(file => file.url.endsWith('.zip'));
    writeFileSync(feedPath, stringify(feed));
    writeFileSync(join(dir, `Sekvona-mac-${arch}.dmg`), 'DMG with Apple ticket');
  }
  assert.deepEqual(collectRelease(input, output, '0.4.3'), { assets: 6, feeds: 3 });
  const feed = parse(readFileSync(join(output, 'latest-mac.yml'), 'utf8'));
  assert.deepEqual(feed.files.map(file => file.url), [
    'Sekvona-mac-arm64.zip',
    'Sekvona-mac-x64.zip',
  ]);
  assert.equal(readFileSync(join(output, 'Sekvona-mac-arm64.dmg'), 'utf8'), 'DMG with Apple ticket');
});
