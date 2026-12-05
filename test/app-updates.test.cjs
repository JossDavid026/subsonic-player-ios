const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(require.resolve(file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => dependencies[name], URL, TextDecoder });
  return exports;
}

const manifest = load('../src/updates/manifest.ts');
const baseArtifact = {
  version: '2.0.0.10',
  downloadURL: 'https://example.test/artifact',
  sha256: '3a'.repeat(32),
  size: 2048,
  notes: 'Notas de prueba',
};
const phone = {
  applicationId: 'com.subsonic.player',
  versionCode: 42,
  track: 'mobile',
  supportedAbis: ['arm64-v8a', 'armeabi-v7a'],
  sdkVersion: 28,
};
const arm64 = { ...baseArtifact, applicationId: phone.applicationId, versionCode: 43, minSdkVersion: 24, abis: ['arm64-v8a'] };
const armv7 = { ...arm64, downloadURL: 'https://example.test/armv7.apk', abis: ['armeabi-v7a'] };
const tv = { ...arm64, downloadURL: 'https://example.test/tv.apk', versionCode: 39, abis: phone.supportedAbis };
const releases = (mobile = [arm64, armv7], tvEntries = [tv]) => ({
  schemaVersion: 1,
  android: { mobile, tv: tvEntries },
});

test('Android selecciona el canal compilado aun con el mismo identificador y códigos distintos', () => {
  assert.equal(manifest.selectAndroidUpdate(releases(), phone).versionCode, 43);
  assert.equal(manifest.selectAndroidUpdate(releases(), { ...phone, track: 'tv' }), undefined);
  assert.equal(manifest.selectAndroidUpdate(releases(), { ...phone, track: 'tv', versionCode: 38 }).versionCode, 39);
  assert.equal(manifest.selectAndroidUpdate(releases([], [tv]), phone), undefined);
  assert.equal(manifest.selectAndroidUpdate(releases(), { ...phone, versionCode: 43 }), undefined);
});

test('Android respeta el orden de ABIs, prefiere el APK específico y detecta el universal compatible', () => {
  const universal = { ...arm64, abis: [...phone.supportedAbis, 'x86_64'], downloadURL: 'https://example.test/universal.apk' };
  assert.equal(manifest.selectAndroidUpdate(releases([universal, armv7, arm64]), phone).downloadURL, arm64.downloadURL);
  assert.equal(manifest.selectAndroidUpdate(releases(), { ...phone, supportedAbis: ['armeabi-v7a'] }).downloadURL, armv7.downloadURL);
  assert.equal(manifest.selectAndroidUpdate(releases([arm64, universal]), { ...phone, supportedAbis: ['x86_64'] }).downloadURL,
    universal.downloadURL);
  assert.equal(manifest.selectAndroidUpdate(releases(), { ...phone, supportedAbis: ['x86'] }), undefined);
});

test('Android descarta otros paquetes, SDK incompatibles, hashes inválidos y HTTP', () => {
  const invalid = [
    { ...arm64, applicationId: 'com.example.other' },
    { ...arm64, minSdkVersion: 29 },
    { ...arm64, sha256: '1234' },
    { ...arm64, downloadURL: 'http://example.test/app.apk' },
    { ...arm64, downloadURL: 'https://user:password@example.test/app.apk' },
    { ...arm64, size: 0 },
  ];
  for (const apk of invalid) assert.equal(manifest.selectAndroidUpdate(releases([apk]), phone), undefined);
  assert.equal(manifest.selectAndroidUpdate({ ...releases(), schemaVersion: 2 }, phone), undefined);
  assert.equal(manifest.selectAndroidUpdate(require('../release-updates/manifest.json'), phone), undefined);
});

test('Más tarde omite el código publicado hasta que llega uno posterior', () => {
  const update = manifest.selectAndroidUpdate(releases(), phone);
  const dismissed = manifest.dismissalValue(update);
  assert.equal(dismissed, '43');
  assert.equal(manifest.isDismissed(update, dismissed), true);
  assert.equal(manifest.isDismissed({ ...update, versionCode: 44 }, dismissed), false);
  assert.equal(manifest.isDismissed(update, 'inválido'), false);
});

test('iOS compara los componentes numéricos, el build y la versión mínima', () => {
  const ios = { ...baseArtifact, bundleIdentifier: phone.applicationId, buildVersion: '5', minOSVersion: '16.0' };
  const catalog = { schemaVersion: 1, ios };
  const update = manifest.selectIOSUpdate(catalog, '2.0.0.9', '99', '17.5.1');
  assert.equal(update.version, '2.0.0.10');
  assert.equal(manifest.selectIOSUpdate(catalog, ios.version, '4', '16.0.0').buildVersion, '5');
  assert.equal(manifest.selectIOSUpdate(catalog, ios.version, '5', '17.5.1'), undefined);
  assert.equal(manifest.selectIOSUpdate(catalog, '2.0.0.9', '4', '15.7.1'), undefined);
  assert.equal(manifest.selectIOSUpdate({ ...catalog, ios: { ...ios, bundleIdentifier: 'com.example.other' } },
    '2.0.0.9', '4', '17.5.1'), undefined);
  assert.equal(manifest.isDismissed(update, manifest.dismissalValue(update)), true);
  assert.equal(manifest.isDismissed({ ...update, buildVersion: '6' }, manifest.dismissalValue(update)), false);
});

test('el manifiesto sigue redirecciones HTTPS y valida cada salto', async () => {
  const urls = [];
  const { fetchManifest } = load('../src/updates/fetchManifest.ts', {
    './manifest': manifest,
    'expo/fetch': {
      fetch: async (url, options) => {
        urls.push(url);
        assert.equal(options.redirect, 'manual');
        assert.equal(options.credentials, 'omit');
        if (urls.length === 1) return new Response(null, { status: 302, headers: { Location: '/manifest.json' } });
        return new Response(JSON.stringify({ schemaVersion: 1, notes: 'México' }));
      },
    },
  });
  const response = await fetchManifest(new AbortController().signal);
  assert.equal(response.notes, 'México');
  assert.deepEqual(urls, [manifest.manifestURL, 'https://github.com/manifest.json']);
});

test('un salto hacia HTTP se rechaza antes de hacer otra solicitud', async () => {
  let requests = 0;
  const { fetchManifest } = load('../src/updates/fetchManifest.ts', {
    './manifest': manifest,
    'expo/fetch': {
      fetch: async () => {
        requests++;
        return new Response(null, { status: 302, headers: { Location: 'http://example.test/manifest.json' } });
      },
    },
  });
  await assert.rejects(fetchManifest(new AbortController().signal), /HTTPS/);
  assert.equal(requests, 1);
});
