/**
 * Leads (rights by role and by sharing), one login for several firms (add a firm to a group, move a firm between
 * groups, make a group), group tasks from a client's page, and super admins approving Masters and group changes.
 * Run: npm run test:leads   (emulator on 8089; OTP_PROVIDER=off)
 */
import './emulator-only.mts';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/firestore/app.ts';
import { db } from '../server/firestore/client.ts';
import { C, type ClientGroupDoc, type CompanyDoc, type UserDoc } from '../server/firestore/types.ts';
import { getById } from '../server/firestore/store.ts';
import { createStaffUser, ensureSuperAdmins } from '../server/firestore/users.ts';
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
await db.collection(C.users).doc(dirId).update({ all_clients: true }); // as a super admin gives in Masters → Client access
const mgrId = await createStaffUser({ role: 'manager', name: 'Ambrish', email: 'a@firm.test', mobile: '9000000002', password: PW });
const empId = await createStaffUser({ role: 'employee', name: 'Deepak', email: 'd@firm.test', mobile: '9000000003', password: PW });
const emp2Id = await createStaffUser({ role: 'employee', name: 'Vivek', email: 'v@firm.test', mobile: '9000000004', password: PW });
const saId = await createStaffUser({ role: 'manager', name: 'Eshan', email: 'e@firm.test', mobile: '9000000005', password: PW });
// The first super admins come from SUPER_ADMIN_EMAILS at start-up, while nobody is one.
const firstRun = await ensureSuperAdmins(['e@firm.test', 'nobody@firm.test']);
const eshanDoc = await getById<UserDoc>(C.users, saId);
const startUp = firstRun.made.join() === saId && firstRun.skipped === 1 && eshanDoc?.super_admin === true && eshanDoc.role === 'director';
const secondRun = await ensureSuperAdmins(['k@firm.test']); // someone is one already: nothing more is given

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
    put: (p: string, b: unknown) => call('PUT', p, b), del: (p: string) => call('DELETE', p), patch: (p: string, b: unknown) => call('PATCH', p, b),
    login: (mode: string, identifier: string, password: string) => call('POST', '/api/auth/login', { mode, identifier, password }),
  };
}

try {
  const dir = browser(), mgr = browser(), emp = browser(), emp2 = browser(), cli = browser(), sa = browser();
  await sa.login('staff', 'e@firm.test', PW);
  await dir.login('staff', 'k@firm.test', PW); await mgr.login('staff', 'a@firm.test', PW);
  await emp.login('staff', 'd@firm.test', PW); await emp2.login('staff', 'v@firm.test', PW);

  check('start-up makes the named email a super admin (a director), skipping an unknown email', startUp, { firstRun, eshanDoc });
  check('once someone is a super admin, the emails give nothing more', secondRun.made.length === 0 && !(await getById<UserDoc>(C.users, dirId))?.super_admin);

  /* ---------- One login for several firms ---------- */
  const a = await dir.post('/api/clients', { group_name: 'Gupta Family', company: { legal_name: 'Gupta Traders', manager_id: mgrId }, contact: { name: 'Raj Gupta', mobile: '9876500001', email: 'raj@gupta.test', password: 'clientpass123' } });
  const b = await dir.post('/api/clients', { group_name: 'Gupta Exports', company: { legal_name: 'Gupta Exports', manager_id: mgrId }, contact: { name: 'Raj G', mobile: '9876500002', email: 'raj2@gupta.test', username: 'raj.exports', password: 'clientpass123' } });
  const solo = await dir.post('/api/clients', { group_name: 'Other Co', company: { legal_name: 'Other Co' } });
  check('three clients made', [a, b, solo].every((r) => r.status === 201), [a.data, b.data, solo.data]);
  check('a new client is not a group: named after the firm', (await getById<ClientGroupDoc>(C.clientGroups, a.data.groupId))?.name === 'Gupta Traders');
  const third = await sa.post(`/api/clients/${a.data.groupId}/companies`, { legal_name: 'gupta textiles', constitution: 'Partnership firm', work_types: [] });
  check('super admin adds a firm to a group at once', third.status === 201, third.data);
  check('unknown work type refused before asking', (await dir.post(`/api/clients/${a.data.groupId}/companies`, { legal_name: 'Gupta Four', work_types: ['nope'] })).status === 400);
  const asked = await dir.post(`/api/clients/${a.data.groupId}/companies`, { legal_name: 'Gupta Four' });
  check('a director adding a firm to a group asks a super admin', asked.status === 202 && asked.data.pending === true, asked.data);
  const firmNamed = async (n: string) => (await db.collection(C.companies).where('legal_name', '==', n).get()).size;
  check('nothing is added until approved', (await firmNamed('Gupta Four')) === 0);
  check('a director cannot decide', (await dir.post(`/api/change-requests/${asked.data.request_id}/decision`, { decision: 'approve' })).status === 403);
  check('super admin turns it down', (await sa.post(`/api/change-requests/${asked.data.request_id}/decision`, { decision: 'reject', note: 'Separate owner' })).status === 200);
  check('turned down: still nothing added', (await firmNamed('Gupta Four')) === 0);
  check('cannot decide twice', (await sa.post(`/api/change-requests/${asked.data.request_id}/decision`, { decision: 'approve' })).status === 409);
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
  check('manager asks to move Gupta Exports into the Gupta group', moved.status === 202, moved.data);
  check('not moved until approved', (await seen()).length === 2);
  const mine = (await mgr.get('/api/change-requests')).data as { id: string; status: string }[];
  check('the manager sees their request waiting', mine.length === 1 && mine[0].status === 'pending', mine);
  check('the director does not see the manager\'s request', ((await dir.get('/api/change-requests')).data as unknown[]).length === 1); // only their own, turned down
  check('employees cannot see requests', (await emp.get('/api/change-requests')).status === 403);
  check('super admin approves the move', (await sa.post(`/api/change-requests/${moved.data.request_id}/decision`, { decision: 'approve' })).status === 200);
  check('the request shows approved', ((await mgr.get('/api/change-requests')).data as { status: string; decided_by_name: string }[])[0]?.decided_by_name === 'Eshan');
  check('the one login now sees all three firms', (await seen()).length === 3, await seen());
  const raj2 = await getById<UserDoc>(C.users, b.data.userId);
  check('the old group was left empty, so its login came along', raj2?.client_group_id === a.data.groupId && raj2?.status === 'active', raj2);
  const contacts = (await dir.get(`/api/companies/${b.data.companyId}`)).data.contacts as { name: string }[];
  check('both logins listed on the moved firm', contacts.length === 2, contacts);
  const audit = (await db.collection(C.audit).where('action', '==', 'company.group_changed').get()).docs.map((d) => JSON.parse(d.data().details));
  check('move is audited with group names', audit.length === 1 && audit[0].from === 'Gupta Exports' && audit[0].to === 'Gupta Traders', audit);
  const moveAudit = (await db.collection(C.audit).where('action', '==', 'company.group_changed').get()).docs[0]?.data();
  check('the move is recorded as the manager\'s', moveAudit?.actor_id === mgrId, moveAudit);
  check('the approval is recorded as the super admin\'s', (await db.collection(C.audit).where('action', '==', 'change_request.approved').where('actor_id', '==', saId).get()).size === 1);

  /* ---------- Making a client group: at least two firms ---------- */
  const x = await sa.post('/api/clients', { company: { legal_name: 'Mehta Steels' } });
  const y = await sa.post('/api/clients', { company: { legal_name: 'Mehta Pipes' } });
  check('a group of one is refused', (await sa.post('/api/client-groups', { name: 'Mehta Family', company_ids: [x.data.companyId] })).status === 400);
  check('the same firm twice is still one', (await sa.post('/api/client-groups', { name: 'Mehta Family', company_ids: [x.data.companyId, x.data.companyId] })).status === 400);
  check('a director asks to make a group', (await dir.post('/api/client-groups', { name: 'Mehta Family', company_ids: [x.data.companyId, y.data.companyId] })).status === 202);
  const mg = await sa.post('/api/client-groups', { name: 'Mehta Family', company_ids: [x.data.companyId, y.data.companyId] });
  check('super admin makes the group at once', mg.status === 201, mg.data);
  const inGroup = async (id: string) => (await getById<CompanyDoc>(C.companies, id))?.group_id;
  check('both firms are in it', (await inGroup(x.data.companyId)) === mg.data.id && (await inGroup(y.data.companyId)) === mg.data.id);
  check('the old one-firm group is left empty', !(await db.collection(C.companies).where('group_id', '==', x.data.groupId).get()).size);
  check('super admin moves Mehta Pipes out', (await sa.put(`/api/companies/${y.data.companyId}/group`, { group_id: solo.data.groupId })).status === 200);
  check('a group left with one firm is that firm again', (await getById<ClientGroupDoc>(C.clientGroups, mg.data.id))?.name === 'Mehta Steels');

  /* ---------- Group task from a client's page ---------- */
  const list = (await dir.get('/api/companies')).data as { id: string; group_id: string }[];
  check('client list carries group ids', list.every((c) => c.group_id));
  const empList = (await emp.get('/api/companies')).data as { group_id?: string }[];
  check('employees get group ids too (for the group option)', Array.isArray(empList) && empList.every((c) => c.group_id), empList);
  const gt = await dir.post('/api/tasks', { group_id: a.data.groupId, type: 'GST return', title: 'GSTR-3B Oct 2026', frequency: 'monthly', period: 'October 2026', assignee_id: empId, reviewer_id: mgrId });
  check('one task per firm in the group', gt.status === 201 && gt.data.ids.length === 3, gt.data);

  /* ---------- Super admins edit, complete and end any task ---------- */
  const [t1, t2, t3] = gt.data.ids as string[];
  check('a director cannot edit a task', (await dir.put(`/api/tasks/${t1}`, { title: 'Changed by director' })).status === 403);
  check('an employee cannot edit a task', (await emp.put(`/api/tasks/${t1}`, { title: 'Changed by employee' })).status === 403);
  check('the task page offers edit and complete only to a super admin',
    (await sa.get(`/api/tasks/${t1}`)).data.can.edit === true && (await sa.get(`/api/tasks/${t1}`)).data.can.complete === true && (await dir.get(`/api/tasks/${t1}`)).data.can.edit === false);
  check('assignee and reviewer still differ', (await sa.put(`/api/tasks/${t1}`, { assignee_id: mgrId })).status === 400);
  const ed = await sa.put(`/api/tasks/${t1}`, { title: 'GSTR-3B Oct 2026 (revised)', due_date: '2026-11-20', assignee_id: emp2Id, priority: 'urgent' });
  check('super admin edits a task', ed.status === 200, ed.data);
  const after1 = (await sa.get(`/api/tasks/${t1}`)).data;
  check('the change shows, with a note in the activity', after1.title === 'GSTR-3B Oct 2026 (revised)' && after1.due_date === '2026-11-20' && after1.assignee_id === emp2Id
    && after1.priority === 'urgent' && after1.events.some((e: any) => e.comment?.startsWith('Changed') && e.actor === 'Eshan'), after1);
  check('the edit is audited', (await db.collection(C.audit).where('action', '==', 'task.edited').get()).size === 1);
  check('clearing a date works', (await sa.put(`/api/tasks/${t1}`, { due_date: null })).status === 200 && (await sa.get(`/api/tasks/${t1}`)).data.due_date === null);
  check('a director cannot mark it completed', (await dir.post(`/api/tasks/${t2}/complete`, { comment: 'Filed already' })).status === 403);
  check('a reason is needed', (await sa.post(`/api/tasks/${t2}/complete`, {})).status === 400);
  check('super admin marks a task completed before it is submitted', (await sa.post(`/api/tasks/${t2}/complete`, { comment: 'Filed already by the client' })).status === 200
    && (await sa.get(`/api/tasks/${t2}`)).data.status === 'approved');
  check('...only once', (await sa.post(`/api/tasks/${t2}/complete`, { comment: 'Again' })).status === 409);
  check('a closed task cannot be edited', (await sa.put(`/api/tasks/${t2}`, { title: 'Too late now' })).status === 409);
  check('super admin ends a task', (await sa.post(`/api/tasks/${t3}/cancel`, { comment: 'Not needed this month' })).status === 200
    && (await sa.get(`/api/tasks/${t3}`)).data.status === 'cancelled');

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

  /* ---------- Masters: super admins change them; directors and managers ask ---------- */
  check('me: the super admin is one', (await sa.get('/api/auth/me')).data.user.super_admin === true);
  check('me: a director is not', (await dir.get('/api/auth/me')).data.user.super_admin === false);
  check('no screen can make a super admin', (await sa.put(`/api/users/${dirId}/masters`, { on: true })).status === 404);
  const rightsList = (await mgr.get('/api/rights')).data as { id: string; super_admin?: boolean }[];
  check('a manager reads the rights, with who is super admin', rightsList.find((p) => p.id === saId)?.super_admin === true, rightsList);
  check('employees cannot read the rights', (await emp.get('/api/rights')).status === 403);
  check('employees cannot ask for Masters changes', (await emp.post('/api/designations', { name: 'Senior Accountant' })).status === 403);
  const titleNamed = async (n: string) => (await db.collection(C.designations).where('name', '==', n).get()).size;
  const askTitle = await mgr.post('/api/designations', { name: 'Senior Accountant' });
  check('a manager adding a designation asks', askTitle.status === 202 && !(await titleNamed('Senior Accountant')), askTitle.data);
  check('a director adding a work type asks', (await dir.post('/api/work-types', { name: 'Valuation' })).status === 202 && !(await db.collection(C.workTypes).doc('valuation').get()).exists);
  check('super admin approves the designation', (await sa.post(`/api/change-requests/${askTitle.data.request_id}/decision`, { decision: 'approve' })).status === 200);
  check('now it exists', (await titleNamed('Senior Accountant')) === 1);
  check('a stale request fails and stays waiting', (await mgr.post('/api/designations', { name: 'Partner' })).status === 202
    && (await sa.post('/api/designations', { name: 'Partner' })).status === 201);
  const stale = ((await sa.get('/api/change-requests')).data as { id: string; label: string; status: string }[]).find((r) => r.label.includes('Partner'))!;
  check('approving it now is refused (the name is taken)', (await sa.post(`/api/change-requests/${stale.id}/decision`, { decision: 'approve' })).status === 409);
  check('...and it can still be turned down', (await sa.post(`/api/change-requests/${stale.id}/decision`, { decision: 'reject' })).status === 200);
  const empRights = { view: true, edit: false, move: true, moveFolder: false, renameFile: false, renameFolder: false, download: true, downloadFolder: false, delete: false, deleteFolder: false };
  check('a manager changing an employee\'s rights asks', (await mgr.put(`/api/users/${empId}/rights`, { rights: empRights })).status === 202);
  check('the rights are unchanged until approved', !(await getById<UserDoc>(C.users, empId))?.rights);
  check('manager cannot ask to change their own rights', (await mgr.put(`/api/users/${mgrId}/rights`, { rights: { ...empRights, delete: true } })).status === 400);
  check('manager cannot ask to change their own client access', (await mgr.put(`/api/users/${mgrId}/clients`, { company_ids: [], all_clients: true })).status === 403);
  check('manager cannot ask to change roles', (await mgr.put(`/api/users/${empId}/role`, { role: 'manager' })).status === 403);
  check('a director asks to change a role', (await dir.put(`/api/users/${empId}/role`, { role: 'manager' })).status === 202 && (await getById<UserDoc>(C.users, empId))?.role === 'employee');
  check('super admin sets an employee\'s clients at once', (await sa.put(`/api/users/${empId}/clients`, { company_ids: [a.data.companyId] })).status === 200);
  check('manager sees client access fields in the staff list', ((await mgr.get('/api/users')).data as { id: string; client_ids?: string[] }[]).find((u) => u.id === empId)?.client_ids?.length === 1);
  check('requests are audited', (await db.collection(C.audit).where('action', '==', 'change_request.created').get()).size >= 7);

  /* ---------- Super admin is a role, given in the portal by super admins only ---------- */
  const rahulId = await createStaffUser({ role: 'employee', name: 'Rahul', email: 'r@firm.test', mobile: '9000000006', password: PW });
  check('a director cannot give the Super admin role', (await dir.put(`/api/users/${rahulId}/role`, { role: 'super_admin' })).status === 403);
  check('a director cannot change a super admin\'s role', (await dir.put(`/api/users/${saId}/role`, { role: 'manager' })).status === 403);
  check('a super admin cannot change their own role', (await sa.put(`/api/users/${saId}/role`, { role: 'director' })).status === 400);
  check('a super admin makes Rahul a super admin', (await sa.put(`/api/users/${rahulId}/role`, { role: 'super_admin' })).status === 200);
  const rahul = ((await sa.get('/api/rights')).data as { id: string; role: string; super_admin: boolean }[]).find((p) => p.id === rahulId);
  check('...stored as a director with the role', rahul?.role === 'director' && rahul.super_admin === true, rahul);
  check('...and the staff list says so', ((await dir.get('/api/users')).data as { id: string; super_admin: boolean }[]).find((p) => p.id === rahulId)?.super_admin === true);
  check('making a super admin a manager takes the role away', (await sa.put(`/api/users/${rahulId}/role`, { role: 'manager' })).status === 200
    && !(await getById<UserDoc>(C.users, rahulId))?.super_admin && (await getById<UserDoc>(C.users, rahulId))?.role === 'manager');
  const newSa = { name: 'Neha Super', role: 'super_admin', email: 'n@firm.test', mobile: '9000000007', password: 'neha super pass 1' };
  check('a director cannot add a super admin', (await dir.post('/api/users', newSa)).status === 403);
  const added = await sa.post('/api/users', newSa);
  check('a super admin adds one', added.status === 201 && (await getById<UserDoc>(C.users, added.data.id))?.super_admin === true, added.data);

  /* ---------- Directors set anyone's password ---------- */
  const NEW = 'deepak reset pass 7';
  check('manager cannot set a staff password', (await mgr.post(`/api/users/${empId}/password`, { password: NEW })).status === 404);
  check('employee cannot set passwords', (await emp.post(`/api/users/${emp2Id}/password`, { password: NEW })).status === 403);
  check('nobody resets their own here', (await dir.post(`/api/users/${dirId}/password`, { password: NEW })).status === 400);
  check('a director cannot reset a super admin\'s password', (await dir.post(`/api/users/${saId}/password`, { password: NEW })).status === 403);
  check('a director cannot turn a super admin off', (await dir.patch(`/api/users/${saId}/status`, { status: 'disabled' })).status === 403);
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

  /* ---------- Directors see only the clients a super admin gives them; only a super admin gives client access ---------- */
  const names = async () => ((await dir.get('/api/companies')).data as { legal_name: string }[]).map((c) => c.legal_name);
  check('a new director starts with no clients', ((await sa.get('/api/users')).data as { id: string; all_clients?: boolean }[]).find((p) => p.id === added.data.id)?.all_clients === true // a super admin: every client
    && ((await sa.get('/api/users')).data as { role: string; super_admin: boolean; all_clients?: boolean }[]).filter((p) => p.role === 'director' && !p.super_admin && p.all_clients !== true).length === 0); // Krishna was given every client
  const raviId = await createStaffUser({ role: 'director', name: 'Ravi', email: 'ravi@firm.test', mobile: '9000000009', password: PW });
  check('...a director nobody gave clients to sees none by default', ((await sa.get('/api/users')).data as { id: string; all_clients?: boolean }[]).find((p) => p.id === raviId)?.all_clients === false);
  check('a director with every client given sees them all', (await names()).includes('Mehta Steels'));
  check('a director cannot change their own access', (await dir.put(`/api/users/${dirId}/clients`, { company_ids: [], all_clients: true })).status === 403);
  check('nor a manager\'s (not even as a request)', (await dir.put(`/api/users/${mgrId}/clients`, { company_ids: [], all_clients: false })).status === 403);
  check('nor make a client set', (await dir.post('/api/client-sets', { name: 'Mine' })).status === 403);
  check('a super admin is never limited', (await sa.put(`/api/users/${saId}/clients`, { company_ids: [], all_clients: false })).status === 404);
  check('a super admin limits the director', (await sa.put(`/api/users/${dirId}/clients`, { company_ids: [a.data.companyId], all_clients: false })).status === 200);
  check('the staff list shows it', ((await sa.get('/api/users')).data as { id: string; all_clients?: boolean }[]).find((p) => p.id === dirId)?.all_clients === false);
  const limited = await names();
  check('now the director sees their ticked and own-added clients, not others', limited.includes('Gupta Traders') && !limited.includes('Mehta Steels'), limited);
  check('another client\'s page is not found', (await dir.get(`/api/companies/${x.data.companyId}`)).status === 404);
  check('a director can be put in a client set', (await sa.put(`/api/client-sets/${(await sa.post('/api/client-sets', { name: 'Directors' })).data.id}`, { company_ids: [x.data.companyId], member_ids: [dirId] })).status === 200
    && (await names()).includes('Mehta Steels'));
  check('a super admin gives every client back', (await sa.put(`/api/users/${dirId}/clients`, { company_ids: [], all_clients: true })).status === 200);
} finally {
  server.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
