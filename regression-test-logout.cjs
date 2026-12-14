const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = readFileSync(__dirname + '/auth.js', 'utf8');
function storage(seed = {}) {
  const data = { ...seed };
  return { getItem: k => data[k] ?? null, setItem: (k,v) => { data[k] = String(v); }, removeItem: k => { delete data[k]; } };
}
function setup(role = 'admin', confirm = true) {
  const localStorage = storage({ pkg_v1_logged_in: 'true', pkg_admin_session: 'true', pkg_admin_username: 'admin', pkg_admin_nama: 'Admin', pkg_v1_user_role: role, pkg_v1_user_username: 'test', pkg_v1_activated: 'true', pkg_v1_account_verified_at: '123', pkg_test_data: 'KEEP' });
  const sessionStorage = storage({ pkg_intended_route: '#/kelola-aktivasi?tab=akun', pkg_v1_unlocked: '1' });
  const calls = { reload: 0, admin: 0, account: 0 };
  const context = { localStorage, sessionStorage, console, confirm: () => confirm,
    document: { readyState: 'loading', addEventListener() {} },
    location: { hash: '#/kelola-aktivasi?tab=akun', reload() { calls.reload++; } },
    window: { PKGSync: { flush() {} }, SupabaseSync: { adminLogout() { calls.admin++; }, logoutAccount() { calls.account++; } } }
  };
  vm.runInNewContext(source, context);
  return { ...context, calls, auth: context.window.PKGAuth };
}
for (const role of ['admin', 'kamad', 'pengawas']) {
  const c = setup(role);
  c.auth.logout();
  assert.equal(c.auth.isLoggedIn(), false);
  assert.equal(c.auth.isAdminLoggedIn(), false);
  assert.equal(c.sessionStorage.getItem('pkg_intended_route'), null);
  assert.equal(c.sessionStorage.getItem('pkg_v1_unlocked'), null);
  assert.equal(c.localStorage.getItem('pkg_v1_account_verified_at'), null);
  assert.equal(c.localStorage.getItem('pkg_test_data'), 'KEEP');
  assert.equal(c.localStorage.getItem('pkg_v1_activated'), 'true');
  assert.equal(c.location.hash, '#/');
  assert.deepEqual(c.calls, { reload: 1, admin: 1, account: 1 });
  console.log('PASS logout ' + role + ': sessions cleared, route reset, data preserved');
}
const cancel = setup('trial', false);
cancel.auth.logout();
assert.equal(cancel.auth.isLoggedIn(), true);
assert.equal(cancel.calls.reload, 0);
console.log('PASS trial cancel keeps session');
