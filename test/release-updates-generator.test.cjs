const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const generator = path.resolve(__dirname, '../scripts/generate-release-updates.py');
const fixtures = String.raw`
from pathlib import Path
import plistlib
import sys
from zipfile import ZipFile

temp = Path(sys.argv[1])
with ZipFile(temp / "fixture.ipa", "w") as ipa:
    ipa.writestr("Payload/Fixture.app/Info.plist", plistlib.dumps({
        "CFBundleName": "Nombre alternativo",
        "CFBundleDisplayName": "Disaylix de prueba",
        "CFBundleIdentifier": "com.subsonic.player",
        "CFBundleShortVersionString": "2.0.0.10",
        "CFBundleVersion": "34.7",
        "MinimumOSVersion": "16.2",
    }, fmt=plistlib.FMT_BINARY))
    ipa.writestr("Payload/Fixture.app/PlugIns/Other.appex/Info.plist", "ignore")
(temp / "fixture-mobile.apk").write_bytes(b"unsigned test data for ARM64")
(temp / "fixture-tv.apk").write_bytes(b"unsigned test data for TV")
(temp / "icon.png").write_bytes(b"\x89PNG\r\n\x1a\nfixture")
(temp / "notes.md").write_text("Notas del fixture con acentos.\n", encoding="utf-8")
`;

function prepareFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disaylix-update-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prepared = spawnSync('python3', ['-c', fixtures, dir], { encoding: 'utf8' });
  assert.equal(prepared.status, 0, prepared.stderr);
  fs.writeFileSync(path.join(dir, 'aapt2'), String.raw`#!/bin/sh
case "$3" in
  *fixture-tv.apk)
    printf "%s\n" "package: name='com.subsonic.player' versionCode='39' versionName='2.0.0.10'" "minSdkVersion:'24'" "native-code: 'arm64-v8a' 'armeabi-v7a'"
    ;;
  *fixture-mobile.apk)
    printf "%s\n" "package: name='com.subsonic.player' versionCode='47' versionName='2.0.0.10'" "sdkVersion:'24'" "native-code: 'arm64-v8a'" "uses-permission: name='android.permission.FOREGROUND_SERVICE_DATA_SYNC'"
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'apksigner'), '#!/bin/sh\ntest "$1" = verify && test -s "$2"\n', { mode: 0o755 });
  return dir;
}

function generate(dir, mobile = 'fixture-mobile.apk', tv = 'fixture-tv.apk') {
  return spawnSync('python3', [generator,
    '--tag', 'fixture-test', '--release-date', '2026-12-05', '--developer-name', 'Equipo de prueba',
    '--app-description', 'Descripción del fixture', '--apk-mobile', mobile, '--apk-tv', tv,
    '--ipa', 'fixture.ipa', '--icon', 'icon.png', '--notes-file', 'notes.md', '--output-dir', 'catalogs',
    '--aapt2', path.join(dir, 'aapt2'), '--apksigner', path.join(dir, 'apksigner'),
  ], { cwd: dir, encoding: 'utf8' });
}

test('el generador lee Info.plist binario y produce un AltSource compatible con hash y tamaño del IPA', t => {
  const dir = prepareFixture(t);
  const result = generate(dir);
  assert.equal(result.status, 0, result.stderr);
  const source = JSON.parse(fs.readFileSync(path.join(dir, 'catalogs/apps.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'catalogs/manifest.json')));
  const apk = fs.readFileSync(path.join(dir, 'fixture-mobile.apk'));
  const ipa = fs.readFileSync(path.join(dir, 'fixture.ipa'));
  const expectedIPAHash = createHash('sha256').update(ipa).digest('hex');
  const releases = 'https://github.com/JossDavid026/subsonic-player-ios/releases';
  const assets = releases + '/download/fixture-test';
  assert.equal(source.name, 'Disaylix');
  assert.equal(source.identifier, 'com.subsonic.player.source');
  assert.equal(source.sourceURL, releases + '/latest/download/apps.json');
  assert.equal(source.apps.length, 1);
  assert.deepEqual(source.apps[0], {
    name: 'Disaylix de prueba',
    bundleIdentifier: 'com.subsonic.player',
    developerName: 'Equipo de prueba',
    localizedDescription: 'Descripción del fixture',
    version: '2.0.0.10',
    versionDate: '2026-12-05',
    versionDescription: 'Notas del fixture con acentos.',
    downloadURL: assets + '/fixture.ipa',
    size: ipa.length,
    iconURL: assets + '/disaylix-icon.png',
    versions: [{
      version: '2.0.0.10',
      buildVersion: '34.7',
      date: '2026-12-05',
      localizedDescription: 'Notas del fixture con acentos.',
      minOSVersion: '16.2',
      downloadURL: assets + '/fixture.ipa',
      size: ipa.length,
      sha256: expectedIPAHash,
    }],
  });
  assert.deepEqual(manifest.ios, {
    bundleIdentifier: 'com.subsonic.player', version: '2.0.0.10', buildVersion: '34.7', minOSVersion: '16.2',
    downloadURL: assets + '/fixture.ipa', size: ipa.length, sha256: expectedIPAHash,
    notes: 'Notas del fixture con acentos.',
  });
  assert.deepEqual(manifest.android.mobile[0], {
    applicationId: 'com.subsonic.player', version: '2.0.0.10', versionCode: 47, minSdkVersion: 24,
    abis: ['arm64-v8a'], downloadURL: assets + '/fixture-mobile.apk', size: apk.length,
    sha256: createHash('sha256').update(apk).digest('hex'), notes: 'Notas del fixture con acentos.',
  });
  assert.equal(manifest.android.tv[0].versionCode, 39);
  assert.deepEqual(manifest.android.tv[0].abis, ['arm64-v8a', 'armeabi-v7a']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'catalogs/disaylix-icon.png')), fs.readFileSync(path.join(dir, 'icon.png')));
});

test('el generador rechaza un APK del canal equivocado sin generar catálogos', t => {
  const dir = prepareFixture(t);
  const result = generate(dir, 'fixture-tv.apk', 'fixture-mobile.apk');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /canal Android mobile/);
  assert.equal(fs.existsSync(path.join(dir, 'catalogs')), false);
});

test('la fuente publicada coincide con el IPA del manifiesto', () => {
  const source = require('../release-updates/apps.json');
  const { ios } = require('../release-updates/manifest.json');
  assert.equal(source.apps.length, 1);
  const [app] = source.apps;
  assert.equal(app.bundleIdentifier, ios.bundleIdentifier);
  assert.equal(app.version, ios.version);
  assert.equal(app.downloadURL, ios.downloadURL);
  for (const field of ['version', 'buildVersion', 'downloadURL', 'size', 'sha256']) {
    assert.equal(app.versions[0][field], ios[field]);
  }
  assert.equal(Object.hasOwn(source, 'marketplaceID'), false);
});
