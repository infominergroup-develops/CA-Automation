/**
 * Leads (rights by role and by sharing), one login for several firms (add a firm to a group, move a firm between
 * groups) and group tasks from a client's page.
 * Run: npm run test:leads   (emulator on 8089; OTP_PROVIDER=off)
 */
import './emulator-only.mts';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/firestore/app.ts';
import { db } from '../server/firestore/client.ts';
import { C, type UserDoc } from '../server/firestore/types.ts';
import { getById } from '../server/firestore/store.ts';
import { createStaffUser } from '../server/firestore/users.ts';
import { ensureSettingDefaults } from '../server/firestore/settings.ts';
import { ensureCategories } from '../server/firestore/documents.ts';

if (process.env.OTP_PROVIDER !== 'off') throw new Error('Run with OTP_PROVIDER=off');
let pass = 0, fail = 0;
const check = (name: string, cond: unknown, extra: unknown = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra)}`); };

for (const c of await db.listCollections()) await db.recursiveDelete(c);
await ensureSettingDefaults();
await ensureCategories();
const PW = 'correct horse 99';
const dirId = await createStaffUser({ role: 'director', name: 'Krishna', email: 'k@firm.test', mobile: '9000000001', password: PW });
const mgrId = await createStaffUser({ role: 'manager', name: 'Ambrish', email: 'a@firm.test', mobile: '9000000002', password: PW });
const empId = await createStaffUser({ role: 'employee', name: 'Deepak', email: 'd@firm.test', mobile: '9000000003', password: PW });
const emp2Id = await createStaffUser({ role: 'employee', name: 'Vivek', email: 'v@firm.test', mobile: '9000000004', password: PW });

const server = createApp().listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
function browser() {
  let cookie = '';
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), 'x-requested-with': 'fetch', origin: 'http://localhost:5173', cookie },
    });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: (r.headers.get('content-type') ?? '').includes('json') ? await r.json() as any : null };
  };
  return {
    get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b), del: (p: string) => call('DELETE', p),
    login: (mode: string, identifier: string, password: string) => call('POST', '/api/auth/login', { mode, identifier, password }),
  };
}

try {
  const dir = browser(), mgr = browser(), emp = browser(), emp2 = browser(), cli = browser();
  await dir.login('staff', 'k@firm.test', PW); await mgr.login('staff', 'a@firm.test', PW);
  await emp.login('staff', 'd@firm.test', PW); await emp2.login('staff', 'v@firm.test', PW);

  /* ---------- One login for several firms ---------- */
  const a = await dir.post('/api/clients', { group_name: 'Gupta Family', company: { legal_name: 'Gupta Traders', manager_id: mgrId }, contact: { name: 'Raj Gupta', mobile: '9876500001', email: 'raj@gupta.test', password: 'clientpass123' } });
  const b = await dir.post('/api/clients', { group_name: 'Gupta Exports', company: { legal_name: 'Gupta Exports', manager_id: mgrId }, contact: { name: 'Raj G', mobile: '9876500002', email: 'raj2@gupta.test', username: 'raj.exports', password: 'clientpass123' } });
  const solo = await dir.post('/api/clients', { group_name: 'Other Co', company: { legal_name: 'Other Co' } });
  check('three clients made', [a, b, solo].every((r) => r.status === 201), [a.data, b.data, solo.data]);
  const third = await dir.post(`/api/clients/${a.data.groupId}/companies`, { legal_name: 'gupta textiles', constitution: 'Partnership firm', work_types: [] });
  check('a firm is added to an existing group', third.status === 201, third.data);
  check('unknown work type refused there', (await dir.post(`/api/clients/${a.data.groupId}/companies`, { legal_name: 'Gupta Four', work_types: ['nope'] })).status === 400);
  check('client signs in', (await cli.login('client', 'raj@gupta.test', 'clientpass123')).data?.signedIn === true);
  await cli.post('/api/privacy/consent', { purposes: ['service'], version: (await cli.get('/api/privacy/notice')).data.version });
  const seen = async () => ((await cli.get('/api/companies')).data as { legal_name: string }[]).map((c) => c.legal_name).sort();
  check('one login sees both firms of its group', JSON.stringify(await seen()) === JSON.stringify(['Gupta Textiles', 'Gupta Traders']), await seen());

  check('cannot move into its own group', (await dir.put(`/api/companies/${b.data.companyId}/group`, { group_id: b.data.groupId })).status === 400);
  check('unknown group refused', [400, 404].includes((await dir.put(`/api/companies/${b.data.companyId}/group`, { group_id: '00000000-0000-4000-8000-000000000000' })).status));
  check('employee cannot move firms', (await emp.put(`/api/companies/${b.data.companyId}/group`, { group_id: a.data.groupId })).status === 403);
  await db.collection(C.users).doc(mgrId).update({ all_clients: false, client_ids: [a.data.companyId, b.data.companyId, third.data.id] });
  check('limited manager cannot move into a group they cannot see', (await mgr.put(`/api/companies/${b.data.companyId}/group`, { group_id: solo.data.groupId })).status === 404);
  const moved = await mgr.put(`/api/companies/${b.data.companyId}/group`, { group_id: a.data.groupId });
  check('manager moves Gupta Exports into Gupta Family', moved.status === 200, moved.data);
  check('the one login now sees all three firms', (await seen()).length === 3, await seen());
  const raj2 = await getById<UserDoc>(C.users, b.data.userId);
  check('the old group was left empty, so its login came along', raj2?.client_group_id === a.data.groupId && raj2?.status === 'active', raj2);
  const contacts = (await dir.get(`/api/companies/${b.data.companyId}`)).data.contacts as { name: string }[];
  check('both logins listed on the moved firm', contacts.length === 2, contacts);
  const audit = (await db.collection(C.audit).where('action', '==', 'company.group_changed').get()).docs.map((d) => JSON.parse(d.data().details));
  check('move is audited with group names', audit.length === 1 && audit[0].from === 'Gupta Exports' && audit[0].to === 'Gupta Family', audit);

  /* ---------- Group task from a client's page ---------- */
  const list = (await dir.get('/api/companies')).data as { id: string; group_id: string }[];
  check('client list carries group ids', list.every((c) => c.group_id));
  const empList = (await emp.get('/api/companies')).data as { group_id?: string }[];
  check('employees get group ids too (for the group option)', Array.isArray(empList) && empList.every((c) => c.group_id), empList);
  const gt = await dir.post('/api/tasks', { group_id: a.data.groupId, type: 'GST return', title: 'GSTR-3B Oct 2026', frequency: 'monthly', period: 'October 2026', assignee_id: empId, reviewer_id: mgrId });
  check('one task per firm in the group', gt.status === 201 && gt.data.ids.length === 3, gt.data);

  /* ---------- Leads ---------- */
  check('me: director manages leads', (await dir.get('/api/auth/me')).data.user.leads === 'manage');
  check('me: manager manages leads', (await mgr.get('/api/auth/me')).data.user.leads === 'manage');
  check('me: employee has no leads by default', (await emp.get('/api/auth/me')).data.user.leads === null);
  check('employee cannot list leads', (await emp.get('/api/leads')).status === 403);
  check('client cannot list leads', (await cli.get('/api/leads')).status === 403);

  const lead = { name: 'sharma exports', contact_person: 'anil sharma', mobile: '98765 11111', email: '', city: 'Lucknow', service: 'GST', source: 'Referral', status: 'new', value: 25000, assigned_to: null, start_date: '2026-11-20', next_followup: '2026-11-25', close_date: '', notes: '' };
  const made = await mgr.post('/api/leads', lead);
  check('manager adds a lead', made.status === 201, made.data);
  check('closing before starting refused', (await mgr.post('/api/leads', { ...lead, close_date: '2026-11-01' })).status === 400);
  check('no service refused', (await mgr.post('/api/leads', { ...lead, service: '' })).status === 400);
  check('cannot give a lead to an employee without edit access', (await mgr.post('/api/leads', { ...lead, assigned_to: empId })).status === 400);
  const rows = (await dir.get('/api/leads')).data;
  check('director sees it, names tidied, mobile cleaned', rows.length === 1 && rows[0].name === 'Sharma Exports' && rows[0].contact_person === 'Anil Sharma' && rows[0].mobile === '9876511111' && rows[0].email === null, rows[0]);

  check('employee cannot share leads', (await emp.put(`/api/leads/access/${empId}`, { access: 'edit' })).status === 403);
  check('leads are shared with employees only', (await mgr.put(`/api/leads/access/${mgrId}`, { access: 'view' })).status === 400);
  check('manager shares view with Deepak', (await mgr.put(`/api/leads/access/${empId}`, { access: 'view' })).status === 200);
  check('Deepak now sees leads', (await emp.get('/api/leads')).data?.length === 1);
  check('me says view at once (no new sign-in)', (await emp.get('/api/auth/me')).data.user.leads === 'view');
  check('view cannot add', (await emp.post('/api/leads', lead)).status === 403);
  check('view cannot follow up', (await emp.post(`/api/leads/${made.data.id}/followups`, { note: 'Called' })).status === 403);
  check('Vivek still sees nothing', (await emp2.get('/api/leads')).status === 403);
  const share = (await mgr.get('/api/leads/access')).data as { id: string; access: string | null }[];
  check('access list shows employees and levels', share.length === 2 && share.find((s) => s.id === empId)?.access === 'view', share);

  check('director gives Vivek edit', (await dir.put(`/api/leads/access/${emp2Id}`, { access: 'edit' })).status === 200);
  const upd = await emp2.put(`/api/leads/${made.data.id}`, { ...lead, assigned_to: emp2Id, status: 'proposal' });
  check('edit: Vivek updates the lead and takes it', upd.status === 200, upd.data);
  const fu = await emp2.post(`/api/leads/${made.data.id}/followups`, { note: 'Sent fee proposal', next_followup: '2026-12-02' });
  check('edit: Vivek records a follow-up', fu.status === 201, fu.data);
  const after = (await dir.get('/api/leads')).data[0];
  check('follow-up moves the next follow-up date and shows who', after.next_followup === '2026-12-02' && after.followups[0].by_name === 'Vivek' && after.assigned_name === 'Vivek', after);
  check('edit cannot delete', (await emp2.del(`/api/leads/${made.data.id}`)).status === 403);
  check('cannot take edit away while leads are given to him', (await mgr.put(`/api/leads/access/${emp2Id}`, { access: 'view' })).status === 409);
  check('unknown lead is 404', (await dir.put('/api/leads/nope', lead)).status === 404);

  check('manager deletes the lead', (await mgr.del(`/api/leads/${made.data.id}`)).status === 200);
  check('now edit can be taken away', (await mgr.put(`/api/leads/access/${emp2Id}`, { access: null })).status === 200);
  check('Vivek loses the page at once', (await emp2.get('/api/leads')).status === 403);
  const la = (await db.collection(C.audit).where('object_type', '==', 'lead').get()).size;
  check('lead changes are audited', la >= 4, la);

  /* ---------- Masters given to a manager ---------- */
  check('me: director keeps the Masters', (await dir.get('/api/auth/me')).data.user.masters === true);
  check('me: manager does not by default', (await mgr.get('/api/auth/me')).data.user.masters === false);
  check('manager without Masters cannot read rights', (await mgr.get('/api/rights')).status === 403);
  check('manager without Masters cannot add designations', (await mgr.post('/api/designations', { name: 'Senior Accountant' })).status === 403);
  check('only managers can be given the Masters', (await dir.put(`/api/users/${empId}/masters`, { on: true })).status === 400);
  check('manager cannot give themselves the Masters', (await mgr.put(`/api/users/${mgrId}/masters`, { on: true })).status === 403);
  check('director gives Ambrish the Masters', (await dir.put(`/api/users/${mgrId}/masters`, { on: true })).status === 200);
  check('me says so at once', (await mgr.get('/api/auth/me')).data.user.masters === true);
  const rightsList = (await mgr.get('/api/rights')).data as { id: string; masters?: boolean }[];
  check('manager reads rights, with the Masters flag', rightsList.find((p) => p.id === mgrId)?.masters === true, rightsList);
  check('manager adds a designation', (await mgr.post('/api/designations', { name: 'Senior Accountant' })).status === 201);
  check('manager adds a work type', (await mgr.post('/api/work-types', { name: 'Valuation' })).status === 201);
  const empRights = { view: true, edit: false, move: true, moveFolder: false, renameFile: false, renameFolder: false, download: true, downloadFolder: false, delete: false, deleteFolder: false };
  check('manager changes an employee\'s rights', (await mgr.put(`/api/users/${empId}/rights`, { rights: empRights })).status === 200);
  check('manager cannot change their own rights', (await mgr.put(`/api/users/${mgrId}/rights`, { rights: { ...empRights, delete: true } })).status === 400);
  check('manager cannot change their own client access', (await mgr.put(`/api/users/${mgrId}/clients`, { company_ids: [], all_clients: true })).status === 400);
  check('manager sets an employee\'s clients', (await mgr.put(`/api/users/${empId}/clients`, { company_ids: [a.data.companyId] })).status === 200);
  check('manager still cannot change roles', (await mgr.put(`/api/users/${empId}/role`, { role: 'manager' })).status === 403);
  check('manager sees client access fields in the staff list', ((await mgr.get('/api/users')).data as { id: string; client_ids?: string[] }[]).find((u) => u.id === empId)?.client_ids?.length === 1);
  check('director takes the Masters away', (await dir.put(`/api/users/${mgrId}/masters`, { on: false })).status === 200);
  check('manager loses them at once', (await mgr.get('/api/rights')).status === 403);
  check('giving and taking is audited', (await db.collection(C.audit).where('action', 'in', ['user.masters_given', 'user.masters_removed']).get()).size === 2);
  await dir.put(`/api/users/${mgrId}/masters`, { on: true });
  await dir.put(`/api/users/${mgrId}/role`, { role: 'employee' });
  check('a role change clears the Masters', !(await getById<UserDoc>(C.users, mgrId))?.masters);
  await dir.put(`/api/users/${mgrId}/role`, { role: 'manager' });

  /* ---------- Directors set anyone's password ---------- */
  const NEW = 'deepak reset pass 7';
  check('manager cannot set a staff password', (await mgr.post(`/api/users/${empId}/password`, { password: NEW })).status === 404);
  check('employee cannot set passwords', (await emp.post(`/api/users/${emp2Id}/password`, { password: NEW })).status === 403);
  check('nobody resets their own here', (await dir.post(`/api/users/${dirId}/password`, { password: NEW })).status === 400);
  check('weak password refused', (await dir.post(`/api/users/${empId}/password`, { password: 'short' })).status === 400);
  check('director sets an employee password', (await dir.post(`/api/users/${empId}/password`, { password: NEW })).status === 200);
  check('the employee is signed out at once', (await emp.get('/api/leads')).status === 401);
  check('old password no longer works', (await browser().login('staff', 'd@firm.test', PW)).status === 401);
  check('new password works', (await browser().login('staff', 'd@firm.test', NEW)).data?.signedIn === true);
  check('director sets a manager password', (await dir.post(`/api/users/${mgrId}/password`, { password: 'ambrish reset 77' })).status === 200);
  check('director sets a client password', (await dir.post(`/api/users/${a.data.userId}/password`, { password: 'raj reset pass 88' })).status === 200);
  const mgr2 = browser();
  await mgr2.login('staff', 'a@firm.test', 'ambrish reset 77');
  check('manager still sets their client\'s password', (await mgr2.post(`/api/users/${a.data.userId}/password`, { password: 'raj again pass 99' })).status === 200);
  const resets = (await db.collection(C.audit).where('action', '==', 'user.password_set').get()).size;
  check('each reset is audited', resets === 4, resets);
} finally {
  server.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
