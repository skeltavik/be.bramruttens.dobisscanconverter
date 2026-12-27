const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const readText = (file) => readFileSync(join(__dirname, '..', file), 'utf8');
const read = (file) => JSON.parse(readText(file));
const config = () => ({
  pkg: read('package.json'), lock: read('package-lock.json'),
  ts: read('tsconfig.json'), manifest: read('.homeycompose/app.json'),
  generated: read('app.json'), renovate: read('renovate.json'),
  workflow: readText('.github/workflows/ci.yml'), runtime: process.versions.node,
});

// Only compare the exact selectors and settings of each required local rule.
// This is a contract test, not a reimplementation of Renovate's preset engine.
function requireRule(rules, expected, label) {
  const { isDeepStrictEqual } = require('node:util');
  assert.ok(rules.some(({ description, ...rule }) => isDeepStrictEqual(rule, expected)), label);
}

function withWorkflowNode(workflow, version) {
  const pattern = /^([ \t]*node-version:[ \t]*)([^#\r\n]+?)([ \t]*(?:#.*)?)$/gm;
  assert.equal([...workflow.matchAll(pattern)].length, 1, 'Expected one CI node-version fixture');
  return workflow.replace(pattern, (_, prefix, _current, suffix) => prefix + version + suffix);
}

function checkWorkflow(workflow, runtime) {
  assert.match(runtime, /^22\./, 'Tests must execute on Homey Node 22');
  const versions = [...workflow.matchAll(/^[ \t]*node-version:[ \t]*([^#\r\n]+?)[ \t]*(?:#.*)?$/gm)];
  assert.equal(versions.length, 1, 'Expected one explicit CI node-version');
  assert.match(versions[0][1].trim(), /^(['"]?)22(?:\.(?:x|\d+(?:\.(?:x|\d+))?))?\1$/,
    'CI node-version must stay on Node 22');
}

function check({ pkg, lock, ts, manifest, generated, renovate, workflow, runtime }) {
  checkWorkflow(workflow, runtime);
  const dev = pkg.devDependencies;
  assert.match(dev['@types/node'], /^22\.\d+\.\d+$/, 'Unsupported Node types: exact Node 22 version required');
  assert.match(dev['@tsconfig/node22'], /^22\.\d+\.\d+$/);
  assert.match(dev['@types/homey'], /^npm:homey-apps-sdk-v3-types@1\.\d+\.\d+$/);
  assert.equal(ts.extends, '@tsconfig/node22/tsconfig.json');
  assert.deepEqual(lock.packages[''].devDependencies, dev);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  const packages = lock.packages;
  for (const [name, specifier] of Object.entries({ ...pkg.dependencies, ...dev })) {
    const entry = packages[`node_modules/${name}`];
    const locked = specifier.startsWith('npm:') ? `npm:${entry.name}@${entry.version}` : entry.version;
    assert.equal(specifier, locked, `Direct dependency must match locked exact version: ${name}`);
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (path) assert.match(entry.integrity ?? '', /^sha(?:256|384|512)-[A-Za-z0-9+/=]+$/, `Missing package integrity at ${path}`);
  }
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
  requireRule(rules, {
    matchManagers: ['npm'], matchPackageNames: ['@types/node', '@tsconfig/node22'],
    matchFileNames: ['package.json'], allowedVersions: '>=22.0.0 <23.0.0',
  }, 'npm Node 22 version restriction');
  requireRule(rules, {
    matchPackageNames: ['@tsconfig/node22'], matchUpdateTypes: ['replacement'], enabled: false,
  }, 'Node base replacement restriction must cover every manager');
  requireRule(rules, {
    matchManagers: ['custom.regex'], matchPackageNames: ['@tsconfig/node22'], enabled: false,
  }, 'TSConfig regex runtime target must not be updated independently');
  requireRule(rules, {
    matchManagers: ['github-actions'], matchDepNames: ['node'],
    matchFileNames: ['.github/workflows/ci.yml'], allowedVersions: '>=22.0.0 <23.0.0',
  }, 'CI Node 22 version restriction must match depName');
  requireRule(rules, {
    matchManagers: ['npm'],
    matchPackageNames: ['@tsconfig/node22', '@types/node', 'homey-apps-sdk-v3-types', '@types/homey'],
    matchFileNames: ['package.json'], groupName: 'Homey Node 22 tooling', automerge: false,
  }, 'Keep npm Node 22 tooling updates grouped for review');
  assert.equal(renovate.minimumReleaseAge, '2 days');
  assert.equal(renovate.minimumReleaseAgeBehaviour, 'timestamp-required');
  assert.equal(renovate.internalChecksFilter, 'strict');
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
  c.pkg.devDependencies['@types/node'] = '26.6.11';
  c.lock.packages[''].devDependencies['@types/node'] = '26.6.11';
  assert.throws(() => check(c), /Unsupported Node types/);
});

test('rejects incompatible nested Homey Node types', () => {
  const c = config();
  c.lock.packages['node_modules/@types/homey/node_modules/@types/node'] = { version: '14.18.63', integrity: c.lock.packages['node_modules/@types/node'].integrity };
  assert.throws(() => check(c), /Unsupported Node types/);
});

test('rejects removal of the ESLint compatibility rule', () => {
  const c = config();
  c.renovate.packageRules = c.renovate.packageRules.filter((r) => !r.matchPackageNames?.includes('eslint'));
  assert.throws(() => check(c));
});

// The exact PR #56 change was independent of npm and the lockfile.
test('rejects PR #56 Node 24 TSConfig-only replacement', () => {
  const c = config();
  c.ts.extends = '@tsconfig/node24/tsconfig.json';
  assert.throws(() => check(c), /node24/);
});

test('rejects PR #46 Node 26 CI-only update', () => {
  const c = config();
  for (const supported of ["'22.x'", "'22.22.0'", '"22.22.0"', '22.22.0']) {
    c.workflow = withWorkflowNode(c.workflow, supported);
    check(c);
    assert.throws(() => check({ ...c, workflow: withWorkflowNode(c.workflow, "'26.x'") }),
      /CI node-version must stay on Node 22/);
  }
});

test('rejects actual execution on Node 24 even with a Node 22 workflow', () => {
  const c = config();
  c.runtime = '24.0.0';
  assert.throws(() => check(c), /Tests must execute on Homey Node 22/);
});

test('accepts PR #57 Node 22 TSConfig lockfile update and a Node 22 CI patch', () => {
  const c = config();
  const base = c.lock.packages['node_modules/@tsconfig/node22'];
  base.version = '22.0.7';
  base.resolved = 'https://registry.npmjs.org/@tsconfig/node22/-/node22-22.0.7.tgz';
  base.integrity = 'sha512-xnYM5q+HTeLm+jRBIB7Mu61OyOmNpgzPmJuhwPODSyITDPIWVK2TXxn/+O5fJ4n/P0u/gPsgSyPw/Dl3Cz/L4g==';
  c.workflow = withWorkflowNode(c.workflow, "'22.22.0'");
  c.pkg.devDependencies['@tsconfig/node22'] = '22.0.7';
  c.lock.packages[''].devDependencies['@tsconfig/node22'] = '22.0.7';
  check(c);
});

test('rejects reinstating the npm-only replacement restriction', () => {
  const c = config();
  c.renovate.packageRules.find((r) => r.matchUpdateTypes?.includes('replacement')).matchManagers = ['npm'];
  assert.throws(() => check(c), /replacement restriction must cover every manager/);
});

test('rejects loss of the custom regex restriction', () => {
  const c = config();
  c.renovate.packageRules = c.renovate.packageRules.filter((r) => !r.matchManagers?.includes('custom.regex'));
  assert.throws(() => check(c), /regex runtime target/);
});

test('rejects a CI restriction matching the wrong lookup package instead of depName', () => {
  const c = config();
  const rule = c.renovate.packageRules.find((r) => r.matchManagers?.includes('github-actions'));
  delete rule.matchDepNames;
  rule.matchPackageNames = ['node'];
  assert.throws(() => check(c), /CI Node 22 version restriction/);
});

test('rejects allowing the Node 24 major in npm tooling', () => {
  const c = config();
  c.renovate.packageRules.find((r) => r.matchPackageNames?.includes('@types/node') && r.allowedVersions).allowedVersions = '>=22.0.0 <25.0.0';
  assert.throws(() => check(c), /npm Node 22 version restriction/);
});

test('rejects disabling the npm tooling group or weakening the release age', () => {
  const c = config();
  c.renovate.packageRules.find((r) => r.groupName === 'Homey Node 22 tooling').enabled = false;
  assert.throws(() => check(c), /grouped for review/);
  const d = config();
  d.renovate.minimumReleaseAge = '0 days';
  assert.throws(() => check(d), /2 days/);
});

test('rejects a matching but ranged direct dependency declaration', () => {
  const c = config();
  c.pkg.dependencies.axios = `^${c.lock.packages['node_modules/axios'].version}`;
  c.lock.packages[''].dependencies.axios = c.pkg.dependencies.axios;
  assert.throws(() => check(c), /Direct dependency must match locked exact version/);
});

test('rejects a lockfile dependency without an integrity hash', () => {
  const c = config();
  delete c.lock.packages['node_modules/axios'].integrity;
  assert.throws(() => check(c), /Missing package integrity/);
});
