const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

// Load the real app source with explicit, credential-free SDK/transport doubles.
function load(path, imports) {
  const module = { exports: {} };
  const requireStub = (name) => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  };
  new Function('require', 'module', readFileSync(join(__dirname, '..', path), 'utf8'))(requireStub, module);
  return module.exports;
}

class Base {
  log() {}
}

function fixture() {
  const client = new EventEmitter();
  const subscribed = [];
  const published = [];
  const connections = [];
  client.subscribe = (...args) => subscribed.push(args);
  client.publish = (...args) => published.push(args);
  const imports = {
    homey: { App: Base, Driver: Base, Device: Base },
    mqtt: { connect: (url) => { connections.push(url); return client; } },
  };
  const settings = { get: (name) => ({ mqttUrl: 'mqtt://test.invalid', yamlUrl: 'https://test.invalid/config' })[name] };
  return { client, subscribed, published, connections, imports, settings };
}

test('app initializes the configured MQTT client and listener limit', () => {
  const f = fixture();
  const App = load('app.js', f.imports);
  const app = new App();
  app.homey = { settings: f.settings };
  app.onInit();
  assert.deepEqual(f.connections, ['mqtt://test.invalid']);
  assert.equal(app.client, f.client);
  assert.equal(app.client.getMaxListeners(), 20);
});

test('device subscribes to its state, ignores other addresses, and publishes ON/OFF', async () => {
  const f = fixture();
  const Device = load('drivers/dobissdriver/device.js', f.imports);
  const device = new Device();
  device.homey = { app: { client: f.client } };
  device.getData = () => ({ address: 17 });
  const states = [];
  let listener;
  device.setCapabilityValue = (...args) => states.push(args);
  device.registerCapabilityListener = (capability, handler) => {
    assert.equal(capability, 'onoff');
    listener = handler;
  };
  await device.onInit();
  assert.deepEqual(f.subscribed, [['dobiss/light/17/state']]);
  f.client.emit('message', 'dobiss/light/18/state', Buffer.from('ON'));
  assert.deepEqual(states, []);
  f.client.emit('message', 'dobiss/light/17/state', Buffer.from('ON'));
  f.client.emit('message', 'dobiss/light/17/state', Buffer.from('OFF'));
  assert.deepEqual(states, [['onoff', true], ['onoff', false]]);
  await listener(true, {});
  await listener(false, {});
  assert.deepEqual(f.published, [['dobiss/light/17/state/set', 'ON'], ['dobiss/light/17/state/set', 'OFF']]);
});

test('pairing fetches YAML and maps addresses without connecting to a real service', async () => {
  const f = fixture();
  f.imports.axios = { get: async (url) => {
    assert.equal(url, 'https://test.invalid/config');
    return { data: 'synthetic YAML' };
  } };
  f.imports['js-yaml'] = { load: (data) => {
    assert.equal(data, 'synthetic YAML');
    return [{ name: 'Light', address: 17 }];
  } };
  const Driver = load('drivers/dobissdriver/driver.js', f.imports);
  const driver = new Driver();
  driver.homey = { settings: f.settings };
  driver.onInit();
  assert.deepEqual(f.connections, ['mqtt://test.invalid']);
  assert.deepEqual(await driver.onPairListDevices(), [{ name: 'Light', data: { id: 17, address: 17 } }]);
});
