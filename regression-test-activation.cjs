// Verify login -> activation navigation with an existing account, without reload
// or deleting user data. Stub only the activation renderer (navigation target).
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = readFileSync(__dirname + '/auth.js', 'utf8').replace(
  'function renderActivationScreen() {',
  'function renderActivationScreen() { window.activationOpened = true; return;'
);
const data = { pkg_v1_user_username: 'ya_salam', pkg_v1_user_fullname: 'Ya Salam', pkg_test_data: 'KEEP' };
const elements = new Map();
function element(id) {
  if (!elements.has(id)) elements.set(id, { style: {}, listeners: {}, querySelectorAll: () => [], addEventListener(event, cb) { this.listeners[event] = cb; }, focus() {} });
  return elements.get(id);
}
const context = {
  localStorage: { getItem: k => data[k] ?? null, setItem(k,v) { data[k] = String(v); }, removeItem(k) { delete data[k]; } },
  sessionStorage: { getItem: () => null, removeItem() {} },
  document: { readyState: 'loading', addEventListener() {}, getElementById: element },
  location: { reload() { throw new Error('Activation must not reload'); } },
  window: { location: { hash: '#/' } }, setTimeout() {}, console
};
vm.runInNewContext(source, context);
context.window.PKGAuth.init();
let prevented = false;
element('link-to-activation').listeners.click({ preventDefault() { prevented = true; } });
assert.equal(prevented, true);
assert.equal(context.window.activationOpened, true);
assert.deepEqual(data, { pkg_v1_user_username: 'ya_salam', pkg_v1_user_fullname: 'Ya Salam', pkg_test_data: 'KEEP' });
console.log('PASS existing account opens activation directly; no reload, flags, or data deletion');
