import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { zId, zName, zText } from '../shared.ts';
import { db } from '../firestore/client.ts';
import { HttpError, auditReq, h, parse, requireRole } from '../firestore/http.ts';
import { decide, gated } from '../firestore/approvals.ts';
import { FieldValue, newId, now, query } from '../firestore/store.ts';
import { C, type ChangeRequestDoc, type ClientGroupDoc, type ClientSetDoc, type CompanyDoc, type DesignationDoc, type TaskNameDoc, type UserDoc, type WorkTypeDoc } from '../firestore/types.ts';
import { CLIENT_NEVER, RIGHTS, ROLE_RIGHTS, rightsOf } from '../firestore/rights.ts';
import { groupsOf } from '../firestore/users.ts';
import { seesEveryClient } from '../firestore/authz.ts';

/**
 * The client master: work types per client, named client sets given to staff, and clients ticked per employee.
 * Super admins change it directly; directors and managers see it and ask, and a super admin approves (approvals.ts).
 */
export const masterRouter = Router();
const ASK: ('director' | 'manager')[] = ['director', 'manager'];
/** Client access and client sets: only a super admin changes them; nobody else can even ask. */
const SUPER_ONLY: ('director' | 'manager')[] = [];
/** Super admins, directors and managers see the Masters. */
const viewers = (req: Request, _res: Response, next: NextFunction) =>
  next(!req.user ? new HttpError(401, 'Please sign in.', 'unauthenticated') : req.user.super_admin || ASK.includes(req.user.role as 'manager') ? undefined : new HttpError(403, 'You do not have access to this.', 'forbidden'));
/** Nobody but a super admin asks to change their own access. */
const notSelf = (req: Request) => { if (req.params.id === req.user!.id && !req.user!.super_admin) throw new HttpError(400, 'Ask a super admin to change your own access.'); };

const DEFAULT_WORK = ['GST', 'Income tax', 'TDS', 'Bookkeeping', 'Audit', 'ROC / MCA', 'Payroll'];
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

/** A starting list, written once when there is none. */
export async function ensureWorkTypes(): Promise<void> {
  if (!(await db.collection(C.workTypes).limit(1).get()).empty) return;
  const batch = db.batch();
  DEFAULT_WORK.forEach((name, i) => batch.set(db.collection(C.workTypes).doc(slug(name)), { id: slug(name), name, sort: i }));
  await batch.commit();
}

const ids = z.array(zId).max(5000).transform((a) => [...new Set(a)]);

/** Throws 400 unless every id is an existing client. */
async function checkCompanies(companyIds: string[]) {
  const known = new Set((await query<CompanyDoc>(C.companies)).map((c) => c.id));
  if (!companyIds.every((id) => known.has(id))) throw new HttpError(400, 'Unknown client.');
}

/* ---------- Task names (directors and managers keep the list) ---------- */

masterRouter.get('/task-names', requireRole('director', 'manager', 'employee'), h(async (_req, res) => {
  res.json((await query<TaskNameDoc>(C.taskNames)).sort((a, b) => a.name.localeCompare(b.name)));
}));

masterRouter.post('/task-names', gated('master.task_name_add', ASK, async (req) => {
  const { name } = parse(z.object({ name: zName(80).pipe(z.string().min(2)) }), req.body);
  const id = slug(name);
  if (!id) throw new HttpError(400, 'Use letters or numbers in the name.');
  if ((await db.collection(C.taskNames).doc(id).get()).exists) throw new HttpError(409, `There is already a task called ${name}.`);
  return { label: `Add task name “${name}”`, status: 201, commit: async () => {
    const doc: TaskNameDoc = { id, name };
    await db.collection(C.taskNames).doc(id).create(doc).catch((e) => { throw e?.code === 6 ? new HttpError(409, `There is already a task called ${name}.`) : e; });
    await auditReq(req, { action: 'master.task_name_added', objectType: 'task_name', objectId: id, details: { name } });
    return doc;
  } };
}));

/** Schedules and tasks keep the name they were made with, so removing it here changes nothing already set up. */
masterRouter.delete('/task-names/:id', gated('master.task_name_remove', ASK, async (req) => {
  const ref = db.collection(C.taskNames).doc(String(req.params.id));
  const t = (await ref.get()).data() as TaskNameDoc | undefined;
  if (!t) throw new HttpError(404, 'Not found.');
  return { label: `Remove task name “${t.name}”`, commit: async () => {
    await ref.delete();
    await auditReq(req, { action: 'master.task_name_removed', objectType: 'task_name', objectId: ref.id });
    return { ok: true };
  } };
}));

/** The name of a task picked from the list, or 400. */
export async function taskName(id: string): Promise<string> {
  const t = (await db.collection(C.taskNames).doc(id).get()).data() as TaskNameDoc | undefined;
  if (!t) throw new HttpError(400, 'Choose a task from the list.');
  return t.name;
}

/* ---------- Work types ---------- */

masterRouter.get('/work-types', requireRole('director', 'manager', 'employee'), h(async (_req, res) => {
  res.json((await query<WorkTypeDoc>(C.workTypes)).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)));
}));

masterRouter.post('/work-types', gated('master.work_type_add', ASK, async (req) => {
  const { name } = parse(z.object({ name: zName(60).pipe(z.string().min(2)) }), req.body);
  const id = slug(name);
  if (!id) throw new HttpError(400, 'Use letters or numbers in the name.');
  if ((await db.collection(C.workTypes).doc(id).get()).exists) throw new HttpError(409, `There is already a work type called ${name}.`);
  return { label: `Add work type “${name}”`, status: 201, commit: async () => {
    const doc: WorkTypeDoc = { id, name, sort: 1000 };
    await db.collection(C.workTypes).doc(id).create(doc).catch((e) => { throw e?.code === 6 ? new HttpError(409, `There is already a work type called ${name}.`) : e; });
    await auditReq(req, { action: 'master.work_type_added', objectType: 'work_type', objectId: id, details: { name } });
    return doc;
  } };
}));

masterRouter.delete('/work-types/:id', gated('master.work_type_remove', ASK, async (req) => {
  const id = String(req.params.id);
  const w = (await db.collection(C.workTypes).doc(id).get()).data() as WorkTypeDoc | undefined;
  if (!w) throw new HttpError(404, 'Not found.');
  return { label: `Remove work type “${w.name}” (untags its clients)`, commit: async () => {
    const tagged = await query<CompanyDoc>(C.companies, { where: [['work_types', 'array-contains', id]] });
    const batch = db.batch();
    batch.delete(db.collection(C.workTypes).doc(id));
    tagged.forEach((c) => batch.update(db.collection(C.companies).doc(c.id), { work_types: FieldValue.arrayRemove(id) }));
    await batch.commit();
    await auditReq(req, { action: 'master.work_type_removed', objectType: 'work_type', objectId: id, details: { clients: tagged.length } });
    return { ok: true };
  } };
}));

masterRouter.put('/companies/:id/work-types', gated('master.client_work_types', ASK, async (req) => {
  const { work_types } = parse(z.object({ work_types: z.array(z.string().max(80)).max(50).transform((a) => [...new Set(a)]) }), req.body);
  const types = new Map((await query<WorkTypeDoc>(C.workTypes)).map((w) => [w.id, w.name]));
  if (!work_types.every((w) => types.has(w))) throw new HttpError(400, 'Unknown work type.');
  const ref = db.collection(C.companies).doc(String(req.params.id));
  const c = (await ref.get()).data() as CompanyDoc | undefined;
  if (!c) throw new HttpError(404, 'Not found.');
  return { label: `Set work types of ${c.legal_name}: ${work_types.map((w) => types.get(w)).join(', ') || 'none'}`, commit: async () => {
    await ref.update({ work_types });
    await auditReq(req, { action: 'client.work_types_set', objectType: 'company', objectId: ref.id, companyId: ref.id, details: { work_types } });
    return { ok: true };
  } };
}));

/* ---------- Client groups given to staff ---------- */

masterRouter.get('/client-sets', viewers, h(async (_req, res) => {
  res.json((await query<ClientSetDoc>(C.clientSets)).sort((a, b) => a.name.localeCompare(b.name)));
}));

masterRouter.post('/client-sets', gated('master.client_set_add', SUPER_ONLY, async (req) => {
  const { name } = parse(z.object({ name: zText(80).min(2) }), req.body);
  return { label: `Create client set “${name}”`, status: 201, commit: async () => {
    const doc: ClientSetDoc = { id: newId(), name, company_ids: [], member_ids: [], created_at: now(), created_by: req.user!.id };
    await db.collection(C.clientSets).doc(doc.id).set(doc);
    await auditReq(req, { action: 'client_set.created', objectType: 'client_set', objectId: doc.id, details: { name } });
    return doc;
  } };
}));

masterRouter.put('/client-sets/:id', gated('master.client_set_change', SUPER_ONLY, async (req) => {
  const b = parse(z.object({ name: zText(80).min(2).optional(), company_ids: ids.optional(), member_ids: ids.optional() }), req.body);
  const ref = db.collection(C.clientSets).doc(String(req.params.id));
  const set = (await ref.get()).data() as ClientSetDoc | undefined;
  if (!set) throw new HttpError(404, 'Not found.');
  if (b.company_ids) await checkCompanies(b.company_ids);
  if (b.member_ids) {
    const staff = new Set((await query<UserDoc>(C.users)).filter((u) => u.role !== 'client' && !u.super_admin).map((u) => u.id));
    if (!b.member_ids.every((id) => staff.has(id))) throw new HttpError(400, 'Only staff (not super admins) can be given a group.');
  }
  const what = [b.name && b.name !== set.name && `rename to “${b.name}”`, b.company_ids && `${b.company_ids.length} clients`, b.member_ids && `${b.member_ids.length} staff`].filter(Boolean).join(', ');
  return { label: `Change client set “${set.name}”: ${what || 'no change'}`, commit: async () => {
    await ref.update(Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
    await auditReq(req, { action: 'client_set.updated', objectType: 'client_set', objectId: ref.id, details: b });
    return { ok: true };
  } };
}));

masterRouter.delete('/client-sets/:id', gated('master.client_set_remove', SUPER_ONLY, async (req) => {
  const ref = db.collection(C.clientSets).doc(String(req.params.id));
  const set = (await ref.get()).data() as ClientSetDoc | undefined;
  if (!set) throw new HttpError(404, 'Not found.');
  return { label: `Delete client set “${set.name}”`, commit: async () => {
    await ref.delete();
    await auditReq(req, { action: 'client_set.deleted', objectType: 'client_set', objectId: ref.id, details: { name: set.name } });
    return { ok: true };
  } };
}));

/* ---------- Clients ticked per employee ---------- */

/** Clients ticked for an employee or a manager; for a manager also whether they see every client (`all_clients`). */
masterRouter.put('/users/:id/clients', gated('master.user_clients', SUPER_ONLY, async (req) => {
  notSelf(req);
  const { company_ids, all_clients } = parse(z.object({ company_ids: ids, all_clients: z.boolean().optional() }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  // Super admins always see every client; directors and managers see every client unless limited here.
  if (!u || u.role === 'client' || u.super_admin) throw new HttpError(404, 'Not found.');
  await checkCompanies(company_ids);
  const limitable = u.role === 'manager' || u.role === 'director';
  const every = limitable && seesEveryClient({ ...u, all_clients: all_clients ?? u.all_clients });
  return { label: `Set the clients ${u.name} sees: ${every ? 'every client' : `${company_ids.length} ticked`}`, commit: async () => {
    await ref.update({ client_ids: company_ids, ...(limitable && all_clients !== undefined && { all_clients }), updated_at: now() });
    await auditReq(req, { action: 'user.clients_set', objectType: 'user', objectId: ref.id, details: { clients: company_ids.length, ...(limitable && { all_clients: every }) } });
    return { ok: true };
  } };
}));

/* ---------- Designations ---------- */

masterRouter.get('/designations', viewers, h(async (_req, res) => {
  res.json((await query<DesignationDoc>(C.designations)).sort((a, b) => a.name.localeCompare(b.name)));
}));

async function assertNewName(name: string, exceptId?: string) {
  const taken = (await query<DesignationDoc>(C.designations)).some((d) => d.id !== exceptId && d.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new HttpError(409, `There is already a designation called ${name}.`);
}

masterRouter.post('/designations', gated('master.designation_add', ASK, async (req) => {
  const { name } = parse(z.object({ name: zName(60).pipe(z.string().min(2)) }), req.body);
  await assertNewName(name);
  return { label: `Add designation “${name}”`, status: 201, commit: async () => {
    await assertNewName(name);
    const doc: DesignationDoc = { id: newId(), name, created_at: now() };
    await db.collection(C.designations).doc(doc.id).set(doc);
    await auditReq(req, { action: 'master.designation_added', objectType: 'designation', objectId: doc.id, details: { name } });
    return doc;
  } };
}));

masterRouter.put('/designations/:id', gated('master.designation_rename', ASK, async (req) => {
  const { name } = parse(z.object({ name: zName(60).pipe(z.string().min(2)) }), req.body);
  const ref = db.collection(C.designations).doc(String(req.params.id));
  const old = (await ref.get()).data() as DesignationDoc | undefined;
  if (!old) throw new HttpError(404, 'Not found.');
  await assertNewName(name, ref.id);
  return { label: `Rename designation “${old.name}” to “${name}”`, commit: async () => {
    await ref.update({ name });
    await auditReq(req, { action: 'master.designation_renamed', objectType: 'designation', objectId: ref.id, details: { from: old.name, to: name } });
    return { ok: true };
  } };
}));

masterRouter.delete('/designations/:id', gated('master.designation_remove', ASK, async (req) => {
  const ref = db.collection(C.designations).doc(String(req.params.id));
  const old = (await ref.get()).data() as DesignationDoc | undefined;
  if (!old) throw new HttpError(404, 'Not found.');
  return { label: `Remove designation “${old.name}” (cleared from its staff)`, commit: async () => {
    const holders = await query<UserDoc>(C.users, { where: [['designation_id', '==', ref.id]] });
    const batch = db.batch();
    batch.delete(ref);
    holders.forEach((u) => batch.update(db.collection(C.users).doc(u.id), { designation_id: null, updated_at: now() }));
    await batch.commit();
    await auditReq(req, { action: 'master.designation_removed', objectType: 'designation', objectId: ref.id, details: { name: old.name, staff: holders.length } });
    return { ok: true };
  } };
}));

/** Give a staff member a designation, or change or clear it. */
masterRouter.put('/users/:id/designation', gated('master.user_designation', ASK, async (req) => {
  const { designation_id } = parse(z.object({ designation_id: zId.nullable() }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u || u.role === 'client') throw new HttpError(404, 'Not found.');
  const title = designation_id ? ((await db.collection(C.designations).doc(designation_id).get()).data() as DesignationDoc | undefined) : null;
  if (designation_id && !title) throw new HttpError(400, 'Unknown designation.');
  return { label: `Set ${u.name}'s designation to ${title ? `“${title.name}”` : 'none'}`, commit: async () => {
    await ref.update({ designation_id, updated_at: now() });
    await auditReq(req, { action: 'user.designation_set', objectType: 'user', objectId: ref.id, details: { from: u.designation_id ?? null, to: designation_id } });
    return { ok: true };
  } };
}));

/* ---------- Roles and file rights ---------- */

/** Everyone who signs in, with their role and file rights (custom = the director changed them from the role's default). */
masterRouter.get('/rights', viewers, h(async (_req, res) => {
  const [users, groups] = await Promise.all([query<UserDoc>(C.users), query<ClientGroupDoc>(C.clientGroups)]);
  const group = new Map(groups.map((g) => [g.id, g.name]));
  res.json(users.sort((a, b) => a.name.localeCompare(b.name)).map((u) => ({
    id: u.id, name: u.name, role: u.role, status: u.status, email: u.email, username: u.username ?? null,
    group_name: u.role === 'client' ? groupsOf(u).map((g) => group.get(g) ?? '').filter(Boolean).join(', ') : null,
    rights: rightsOf(u), custom: u.role !== 'director' && !!u.rights, super_admin: u.role !== 'client' && !!u.super_admin,
  })));
}));

/** Sets a person's file rights, or `null` to go back to their role's default. Directors always keep every right. */
masterRouter.put('/users/:id/rights', gated('master.user_rights', ASK, async (req) => {
  notSelf(req);
  const rights = parse(z.object({ rights: z.object(Object.fromEntries(RIGHTS.map((r) => [r, z.boolean()])) as Record<(typeof RIGHTS)[number], z.ZodBoolean>).nullable() }), req.body).rights;
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u) throw new HttpError(404, 'Not found.');
  if (u.role === 'director') throw new HttpError(400, 'Directors always have every right.');
  // The role's default is stored as "no custom rights", so a later change to the defaults reaches them.
  const same = rights && RIGHTS.every((r) => rights[r] === ROLE_RIGHTS[u.role][r] || (u.role === 'client' && r in CLIENT_NEVER));
  const after = rightsOf({ role: u.role, rights: same ? null : rights });
  return { label: `Set ${u.name}'s file rights: ${same || !rights ? 'role default' : RIGHTS.filter((r) => after[r]).join(', ') || 'none'}`, commit: async () => {
    await ref.update({ rights: same ? null : rights, updated_at: now() });
    await auditReq(req, { action: 'user.rights_set', objectType: 'user', objectId: ref.id, details: { rights: same ? 'role default' : rights } });
    return { ok: true, rights: after };
  } };
}));

/** A staff member's role, with super admin shown as a role of its own (stored as a director with the flag). */
const roleOf = (u: UserDoc) => (u.super_admin ? 'super_admin' : u.role);
const ROLE_NAME: Record<string, string> = { super_admin: 'super admin', director: 'director', manager: 'manager', employee: 'employee' };

/**
 * Changes a staff member's role. Their file rights go back to the new role's default. Directors ask; a super admin
 * decides. Only a super admin gives or takes the Super admin role, which is every director power and the Masters.
 */
masterRouter.put('/users/:id/role', gated('master.user_role', ['director'], async (req) => {
  const { role } = parse(z.object({ role: z.enum(['super_admin', 'director', 'manager', 'employee']) }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u || u.role === 'client') throw new HttpError(404, 'Not found.'); // a client login is not made staff here
  if (u.id === req.user!.id) throw new HttpError(400, 'You cannot change your own role.'); // so there is always a super admin
  if ((role === 'super_admin' || u.super_admin) && !req.user!.super_admin) throw new HttpError(403, 'Only a super admin can give or take the Super admin role.', 'forbidden');
  if (roleOf(u) === role) throw new HttpError(400, `${u.name} is already a ${ROLE_NAME[role]}.`);
  return { label: `Change ${u.name}'s role from ${ROLE_NAME[roleOf(u)]} to ${ROLE_NAME[role]}`, commit: async () => {
    await ref.update({ role: role === 'super_admin' ? 'director' : role, super_admin: role === 'super_admin', rights: null, updated_at: now() });
    await auditReq(req, { action: 'user.role_changed', objectType: 'user', objectId: ref.id, details: { from: roleOf(u), to: role } });
    return { ok: true };
  } };
}));

/* ---------- Change requests: what directors and managers asked for, waiting for a super admin ---------- */

masterRouter.get('/change-requests', viewers, h(async (req, res) => {
  const all = await query<ChangeRequestDoc>(C.changeRequests);
  const mine = req.user!.super_admin ? all : all.filter((r) => r.requested_by === req.user!.id);
  const waiting = (r: ChangeRequestDoc) => (r.status === 'pending' || r.status === 'approving' ? 0 : 1);
  res.json(mine.sort((a, b) => waiting(a) - waiting(b) || b.created_at.localeCompare(a.created_at)).slice(0, 200)
    .map(({ body: _body, params: _params, ...r }) => r));
}));

masterRouter.post('/change-requests/:id/decision', viewers, h(async (req, res) => {
  const { decision, note } = parse(z.object({ decision: z.enum(['approve', 'reject']), note: zText(300).optional() }), req.body);
  await decide(req, String(req.params.id), decision, note ?? null);
  res.json({ ok: true });
}));
