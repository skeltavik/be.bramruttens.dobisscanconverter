const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const read = (file) => JSON.parse(readFileSync(join(__dirname, '..', file), 'utf8'));
const config = () => ({
  pkg: read('package.json'), lock: read('package-lock.json'),
  ts: read('tsconfig.json'), manifest: read('.homeycompose/app.json'),
  generated: read('app.json'), renovate: read('renovate.json'),
});

function check({ pkg, lock, ts, manifest, generated, renovate }) {
  const dev = pkg.devDependencies;
  assert.equal(dev['@types/node'], '^22.0.0');
  assert.equal(dev['@tsconfig/node22'], '^22.0.0');
  assert.equal(dev['@types/homey'], 'npm:homey-apps-sdk-v3-types@^1.0.0');
  assert.equal(ts.extends, '@tsconfig/node22/tsconfig.json');
  assert.deepEqual(lock.packages[''].devDependencies, dev);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  const packages = lock.packages;
  for (const [path, entry] of Object.entries(packages)) {
    if (/(^|\/)node_modules\/@types\/node$/.test(path)) {
      assert.match(entry.version, /^22\./, `Unsupported Node types at ${path}`);
    }
    if (/(^|\/)node_modules\/@tsconfig\/node\d+$/.test(path)) {
      assert.match(path, /\/node22$/);
      assert.match(entry.version, /^22\./);
    }
  }
  assert.match(packages['node_modules/@types/node'].version, /^22\./);
  assert.match(packages['node_modules/@tsconfig/node22'].version, /^22\./);
  assert.match(packages['node_modules/@types/homey'].version, /^1\./);
  assert.equal(packages['node_modules/@types/homey'].name, 'homey-apps-sdk-v3-types');
  assert.equal(packages['node_modules/@types/homey'].dependencies['@types/node'], '^22.0.0');
  assert.equal(manifest.sdk, 3);
  assert.equal(manifest.compatibility, '>=12.9.0');
  assert.equal(generated.sdk, manifest.sdk);
  assert.equal(generated.compatibility, manifest.compatibility);
  assert.match(packages['node_modules/eslint'].version, /^8\./);
  const rules = renovate.packageRules;
  assert.ok(rules.some((r) => r.matchPackageNames?.includes('eslint') && r.allowedVersions === '>=8.57.1 <9.0.0'));
  assert.ok(rules.some((r) => r.matchPackageNames?.includes('@types/node') && r.allowedVersions === '>=22.0.0 <23.0.0'));
  assert.ok(rules.some((r) => r.matchPackageNames?.includes('@tsconfig/node22') && r.matchUpdateTypes?.includes('replacement') && r.enabled === false));
  assert.ok(rules.some((r) => r.matchPackageNames?.includes('homey-apps-sdk-v3-types') && r.allowedVersions === '>=1.0.0 <2.0.0'));
}

test('Homey runtime, manifest, lockfile and Renovate agree', () => check(config()));

test('rejects a Node 26 tsconfig replacement', () => {
  const c = config();
  c.ts.extends = '@tsconfig/node26/tsconfig.json';
  assert.throws(() => check(c), /node26/);
});

test('rejects a Node 26 types upgrade', () => {
  const c = config();
  c.lock.packages['node_modules/@types/node'].version = '26.6.11';
  assert.throws(() => check(c), /Unsupported Node types/);
});

test('rejects incompatible nested Homey Node types', () => {
  const c = config();
  c.lock.packages['node_modules/@types/homey/node_modules/@types/node'] = { version: '14.18.63' };
  assert.throws(() => check(c), /Unsupported Node types/);
});

test('rejects removal of the ESLint compatibility rule', () => {
  const c = config();
  c.renovate.packageRules = c.renovate.packageRules.filter((r) => !r.matchPackageNames?.includes('eslint'));
  assert.throws(() => check(c));
});
