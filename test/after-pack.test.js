'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const afterPack = require('../build/afterPack');

const { missingFromAsar, cloudConfigProblem, REQUIRED_IN_ASAR } = afterPack;

// A cloud.json the app accepts, and what the build says about one it would not.
const CLOUD = {
  serverUrl: 'https://buddy-server.vercel.app',
  firebaseApiKey: 'AIza-key',
  googleClientId: 'id.apps.googleusercontent.com',
  googleClientSecret: 'GOCSPX-secret',
};
const NOT_VALID =
  'cloud.json in the app is not valid: it needs serverUrl (https), firebaseApiKey, googleClientId and ' +
  'googleClientSecret (see cloud.example.json).';

/**
 * An app.asar holding `files` (names relative to the app folder), made in a temp folder. Each file holds the text in
 * `contents` under its name, or "x".
 */
async function makeAsar(t, files, contents = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-asar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'app');
  for (const name of files) {
    fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    fs.writeFileSync(path.join(app, name), contents[name] ?? 'x');
  }
  const archive = path.join(dir, 'app.asar');
  await asar.createPackage(app, archive);
  return archive;
}

/**
 * What electron-builder hands afterPack for a mac build whose Buddy.app carries `archive` as its app.asar. With no
 * identity named, the build is taken to have a certificate (electron-builder signs after the hook), so the hook stops
 * after its checks and never calls codesign.
 */
function contextFor(t, archive, withEngine = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-pack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resources = path.join(dir, 'Buddy.app', 'Contents', 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.copyFileSync(archive, path.join(resources, 'app.asar'));
  if (withEngine) {
    for (const f of afterPack.UNPACKED_NATIVE) {
      const file = path.join(resources, 'app.asar.unpacked', f);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x');
    }
  }
  return {
    electronPlatformName: 'darwin',
    appOutDir: dir,
    packager: { appInfo: { productFilename: 'Buddy', id: 'com.akshatgg.buddy' }, platformSpecificBuildOptions: {} },
  };
}

test('the three.js loader and environment, and cloud.json, are what the installed app needs', () => {
  assert.deepStrictEqual(REQUIRED_IN_ASAR, [
    'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
    'node_modules/three/examples/jsm/environments/RoomEnvironment.js',
    'cloud.json',
  ]);
});

test('an asar that holds them has nothing missing', async (t) => {
  const archive = await makeAsar(t, ['package.json', ...REQUIRED_IN_ASAR, 'node_modules/three/build/three.module.js']);
  assert.deepStrictEqual(missingFromAsar(archive), []);
});

test('an asar without them names each one that is missing', async (t) => {
  const none = await makeAsar(t, ['package.json', 'node_modules/three/build/three.module.js']);
  assert.deepStrictEqual(missingFromAsar(none), REQUIRED_IN_ASAR);

  const onlyLoader = await makeAsar(t, [REQUIRED_IN_ASAR[0]]);
  assert.deepStrictEqual(missingFromAsar(onlyLoader), REQUIRED_IN_ASAR.slice(1));
});

test('only the exact path counts, not a longer name or the same name somewhere else', async (t) => {
  const archive = await makeAsar(t, [
    'node_modules/three/examples/jsm/loaders/GLTFLoader.js.map',
    'node_modules/three/examples/jsm/loaders/OBJLoader.js',
    'src/node_modules/three/examples/jsm/environments/RoomEnvironment.js',
    'cloud.json.bak',
    'src/cloud.json',
  ]);
  assert.deepStrictEqual(missingFromAsar(archive), REQUIRED_IN_ASAR);
});

test('a packed cloud.json that the app accepts is no problem', async (t) => {
  const archive = await makeAsar(t, ['cloud.json'], { 'cloud.json': JSON.stringify(CLOUD) });
  assert.strictEqual(cloudConfigProblem(archive), null);
});

test('a packed cloud.json that the app would refuse is a problem, in the words the build fails with', async (t) => {
  const refused = [
    '{ not json',
    '[]',
    JSON.stringify({ ...CLOUD, googleClientSecret: ' ' }),
    JSON.stringify({ ...CLOUD, serverUrl: 'http://buddy-server.vercel.app' }),
    fs.readFileSync(path.join(__dirname, '..', 'cloud.example.json'), 'utf8'), // copied and never filled in
  ];
  for (const text of refused) {
    const archive = await makeAsar(t, ['cloud.json'], { 'cloud.json': text });
    assert.strictEqual(cloudConfigProblem(archive), NOT_VALID, text);
  }
});

test('an asar with no cloud.json has no problem to report here: the presence check is what names it', async (t) => {
  const archive = await makeAsar(t, ['package.json']);
  assert.strictEqual(cloudConfigProblem(archive), null);
  assert.deepStrictEqual(missingFromAsar(archive, ['cloud.json']), ['cloud.json']);
});

test('the build fails when cloud.json is not packed, and says to copy cloud.example.json', async (t) => {
  t.mock.method(console, 'log', () => {});
  const archive = await makeAsar(t, REQUIRED_IN_ASAR.filter((name) => name !== 'cloud.json'));
  await assert.rejects(afterPack.default(contextFor(t, archive)), {
    message: /^app\.asar is missing cloud\.json\. .*copy cloud\.example\.json to cloud\.json and fill it in/,
  });
});

test('the build fails when the packed cloud.json is not one the app accepts', async (t) => {
  t.mock.method(console, 'log', () => {});
  const archive = await makeAsar(t, REQUIRED_IN_ASAR, { 'cloud.json': JSON.stringify({ ...CLOUD, firebaseApiKey: '' }) });
  await assert.rejects(afterPack.default(contextFor(t, archive)), { message: NOT_VALID });
});

test('the build goes on when everything is packed and cloud.json is valid', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const archive = await makeAsar(t, REQUIRED_IN_ASAR, { 'cloud.json': JSON.stringify(CLOUD) });
  await afterPack.default(contextFor(t, archive));
  assert.deepStrictEqual(log.mock.calls.map((call) => call.arguments[0]), [
    '  • app.asar holds the three.js loader and environment, and cloud.json',
    '  • cloud.json is in app.asar and valid',
    '  • app.asar.unpacked holds the voice check engine',
  ]);
});

test('the Mac build fails when the voice check engine is not unpacked', async (t) => {
  t.mock.method(console, 'log', () => {});
  const archive = await makeAsar(t, REQUIRED_IN_ASAR, { 'cloud.json': JSON.stringify(CLOUD) });
  await assert.rejects(afterPack.default(contextFor(t, archive, false)), /app\.asar\.unpacked is missing .*sherpa-onnx\.node/);
});

/**
 * A Windows package folder as electron-builder leaves it: resources\\app.asar holding `files` (with `contents`, as in
 * makeAsar), and the helper if `helper`.
 */
async function windowsPackage(t, { files, contents = {}, helper }) {
  const archive = await makeAsar(t, files, contents);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-win-unpacked-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  fs.mkdirSync(path.join(out, 'resources', 'bin'), { recursive: true });
  fs.copyFileSync(archive, path.join(out, 'resources', 'app.asar'));
  if (helper) fs.writeFileSync(path.join(out, 'resources', 'bin', 'buddy-helper.exe'), 'MZ');
  return { appOutDir: out, electronPlatformName: 'win32' };
}

const PACKED = { files: ['package.json', ...REQUIRED_IN_ASAR], contents: { 'cloud.json': JSON.stringify(CLOUD) } };

test('a Windows package with everything packed, a valid cloud.json and the helper passes', async (t) => {
  t.mock.method(console, 'log', () => {});
  const context = await windowsPackage(t, { ...PACKED, helper: true });
  await assert.doesNotReject(afterPack.default(context));
});

test('a Windows package without the helper fails the build: Buddy could not copy, paste or see the screen', async (t) => {
  t.mock.method(console, 'log', () => {});
  const context = await windowsPackage(t, { ...PACKED, helper: false });
  await assert.rejects(afterPack.default(context), /buddy-helper\.exe/);
});

test('a Windows package without the three.js files fails the build: the buddy would not show', async (t) => {
  t.mock.method(console, 'log', () => {});
  const context = await windowsPackage(t, { files: ['package.json', 'cloud.json'], contents: PACKED.contents, helper: true });
  await assert.rejects(afterPack.default(context), /GLTFLoader\.js/);
});

test('a Windows package without a valid cloud.json fails the build, as a Mac one does', async (t) => {
  t.mock.method(console, 'log', () => {});
  const missing = await windowsPackage(t, { files: ['package.json', ...REQUIRED_IN_ASAR.filter((n) => n !== 'cloud.json')], helper: true });
  await assert.rejects(afterPack.default(missing), /^Error: app\.asar is missing cloud\.json/);
  const refused = await windowsPackage(t, { ...PACKED, contents: { 'cloud.json': '{ not json' }, helper: true });
  await assert.rejects(afterPack.default(refused), { message: NOT_VALID });
});

test("the Mac app is signed with Buddy's own certificate when the release has it, else ad-hoc", () => {
  const id = 'c37aa722ff904c1b4f9839a49d761c87a76b487d';
  assert.deepStrictEqual(afterPack.signingIdentity({ MAC_SIGN_IDENTITY: id, MAC_SIGN_KEYCHAIN: '/tmp/k.keychain-db' }),
    { identity: id.toUpperCase(), keychain: '/tmp/k.keychain-db' });
  assert.deepStrictEqual(afterPack.signingIdentity({ MAC_SIGN_IDENTITY: ` ${id}\n` }), { identity: id.toUpperCase(), keychain: null });
  for (const env of [{}, { MAC_SIGN_IDENTITY: '' }, { MAC_SIGN_IDENTITY: 'Buddy Code Signing' }, { MAC_SIGN_IDENTITY: id.slice(1) }]) {
    assert.deepStrictEqual(afterPack.signingIdentity(env), { identity: '-', keychain: null }, JSON.stringify(env));
  }
});

test('the permissions stay across updates only when the identity macOS keeps them for names the certificate', () => {
  const id = 'C37AA722FF904C1B4F9839A49D761C87A76B487D';
  assert.strictEqual(afterPack.keepsPermissions(`designated => identifier "com.akshatgg.buddy" and certificate root = H"${id.toLowerCase()}"`, id), true);
  assert.strictEqual(afterPack.keepsPermissions(`designated => identifier "com.akshatgg.buddy" and certificate leaf = H"${id.toLowerCase()}"`, id), true);
  assert.strictEqual(afterPack.keepsPermissions('designated => cdhash H"a79cdb53ba63a78dbce082452cc893be7cc60039"', id), false, 'ad-hoc: tied to the build');
  assert.strictEqual(afterPack.keepsPermissions('designated => identifier "x" and certificate root = H"0000000000000000000000000000000000000000"', id), false);
});

test('the Mac package must hold the voice check engine outside the asar', () => {
  const { UNPACKED_NATIVE, missingUnpacked } = require('../build/afterPack');
  assert.deepStrictEqual(UNPACKED_NATIVE, [
    'node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node',
    'node_modules/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib',
    'node_modules/sherpa-onnx-darwin-arm64/libonnxruntime.dylib',
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unpacked-'));
  assert.deepStrictEqual(missingUnpacked(dir), UNPACKED_NATIVE);
  for (const f of UNPACKED_NATIVE) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
  assert.deepStrictEqual(missingUnpacked(dir), []);
});

test('the build config unpacks the voice check engine on the Mac and on Windows (the PC has "only my voice" too)', () => {
  const config = require('../electron-builder.config');
  assert.ok(config.asarUnpack.includes('node_modules/sherpa-onnx-darwin-arm64/**'));
  assert.ok(config.asarUnpack.includes('node_modules/sherpa-onnx-win-x64/**'));
  assert.ok(config.asarUnpack.includes('node_modules/sherpa-onnx-node/**'));
  assert.ok(!(config.win.files || []).some((f) => /sherpa/.test(f)), 'the Windows build keeps the engine');
  const pkg = require('../package.json');
  assert.strictEqual(pkg.optionalDependencies['sherpa-onnx-win-x64'], '1.13.8');
  assert.strictEqual(pkg.overrides['sherpa-onnx-win-x64'], '1.13.8');
});
