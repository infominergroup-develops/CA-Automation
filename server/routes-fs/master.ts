import { Router } from 'express';
import { z } from 'zod';
import { zId, zText } from '../shared.ts';
import { db } from '../firestore/client.ts';
import { HttpError, auditReq, h, parse, requireRole } from '../firestore/http.ts';
import { FieldValue, newId, now, query } from '../firestore/store.ts';
import { C, type ClientGroupDoc, type ClientSetDoc, type CompanyDoc, type DesignationDoc, type FaqDoc, type TaskNameDoc, type UserDoc, type WorkTypeDoc } from '../firestore/types.ts';
import { RIGHTS, ROLE_RIGHTS, rightsOf } from '../firestore/rights.ts';

/** The client master: work types per client, named client groups given to staff, and clients ticked per employee. */
export const masterRouter = Router();
const director = requireRole('director');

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

masterRouter.post('/task-names', requireRole('director', 'manager'), h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(80).min(2) }), req.body);
  const id = slug(name);
  if (!id) throw new HttpError(400, 'Use letters or numbers in the name.');
  const doc: TaskNameDoc = { id, name };
  await db.collection(C.taskNames).doc(id).create(doc).catch((e) => { throw e?.code === 6 ? new HttpError(409, `There is already a task called ${name}.`) : e; });
  await auditReq(req, { action: 'master.task_name_added', objectType: 'task_name', objectId: id, details: { name } });
  res.status(201).json(doc);
}));

/** Schedules and tasks keep the name they were made with, so removing it here changes nothing already set up. */
masterRouter.delete('/task-names/:id', requireRole('director', 'manager'), h(async (req, res) => {
  const ref = db.collection(C.taskNames).doc(String(req.params.id));
  if (!(await ref.get()).exists) throw new HttpError(404, 'Not found.');
  await ref.delete();
  await auditReq(req, { action: 'master.task_name_removed', objectType: 'task_name', objectId: ref.id });
  res.json({ ok: true });
}));

/** The name of a task picked from the list, or 400. */
export async function taskName(id: string): Promise<string> {
  const t = (await db.collection(C.taskNames).doc(id).get()).data() as TaskNameDoc | undefined;
  if (!t) throw new HttpError(400, 'Choose a task from the list.');
  return t.name;
}

/* ---------- Help & FAQ (directors post, all staff read) ---------- */

const faqBody = z.object({ topic: zText(60).default(''), question: zText(300).min(5, 'Write the question in at least 5 letters.'), answer: zText(10000).min(2, 'Write an answer.') });

masterRouter.get('/faqs', requireRole('director', 'manager', 'employee'), h(async (_req, res) => {
  res.json((await query<FaqDoc>(C.faqs)).sort((a, b) => a.topic.localeCompare(b.topic) || a.question.localeCompare(b.question)));
}));

masterRouter.post('/faqs', director, h(async (req, res) => {
  const b = parse(faqBody, req.body);
  const at = now();
  const doc: FaqDoc = { id: newId(), ...b, created_by: req.user!.id, created_at: at, updated_by: req.user!.id, updated_at: at };
  await db.collection(C.faqs).doc(doc.id).set(doc);
  await auditReq(req, { action: 'faq.added', objectType: 'faq', objectId: doc.id, details: { question: b.question } });
  res.status(201).json(doc);
}));

masterRouter.put('/faqs/:id', director, h(async (req, res) => {
  const b = parse(faqBody, req.body);
  const ref = db.collection(C.faqs).doc(String(req.params.id));
  if (!(await ref.get()).exists) throw new HttpError(404, 'Not found.');
  await ref.update({ ...b, updated_by: req.user!.id, updated_at: now() });
  await auditReq(req, { action: 'faq.changed', objectType: 'faq', objectId: ref.id, details: { question: b.question } });
  res.json({ ok: true });
}));

masterRouter.delete('/faqs/:id', director, h(async (req, res) => {
  const ref = db.collection(C.faqs).doc(String(req.params.id));
  const old = (await ref.get()).data() as FaqDoc | undefined;
  if (!old) throw new HttpError(404, 'Not found.');
  await ref.delete();
  await auditReq(req, { action: 'faq.removed', objectType: 'faq', objectId: ref.id, details: { question: old.question } });
  res.json({ ok: true });
}));

/* ---------- Work types ---------- */

masterRouter.get('/work-types', requireRole('director', 'manager', 'employee'), h(async (_req, res) => {
  res.json((await query<WorkTypeDoc>(C.workTypes)).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)));
}));

masterRouter.post('/work-types', director, h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(60).min(2) }), req.body);
  const id = slug(name);
  if (!id) throw new HttpError(400, 'Use letters or numbers in the name.');
  const doc: WorkTypeDoc = { id, name, sort: 1000 };
  await db.collection(C.workTypes).doc(id).create(doc).catch((e) => { throw e?.code === 6 ? new HttpError(409, `There is already a work type called ${name}.`) : e; });
  await auditReq(req, { action: 'master.work_type_added', objectType: 'work_type', objectId: id, details: { name } });
  res.status(201).json(doc);
}));

masterRouter.delete('/work-types/:id', director, h(async (req, res) => {
  const id = String(req.params.id);
  const tagged = await query<CompanyDoc>(C.companies, { where: [['work_types', 'array-contains', id]] });
  const batch = db.batch();
  batch.delete(db.collection(C.workTypes).doc(id));
  tagged.forEach((c) => batch.update(db.collection(C.companies).doc(c.id), { work_types: FieldValue.arrayRemove(id) }));
  await batch.commit();
  await auditReq(req, { action: 'master.work_type_removed', objectType: 'work_type', objectId: id, details: { clients: tagged.length } });
  res.json({ ok: true });
}));

masterRouter.put('/companies/:id/work-types', director, h(async (req, res) => {
  const { work_types } = parse(z.object({ work_types: z.array(z.string().max(80)).max(50).transform((a) => [...new Set(a)]) }), req.body);
  const known = new Set((await query<WorkTypeDoc>(C.workTypes)).map((w) => w.id));
  if (!work_types.every((w) => known.has(w))) throw new HttpError(400, 'Unknown work type.');
  const ref = db.collection(C.companies).doc(String(req.params.id));
  if (!(await ref.get()).exists) throw new HttpError(404, 'Not found.');
  await ref.update({ work_types });
  await auditReq(req, { action: 'client.work_types_set', objectType: 'company', objectId: ref.id, companyId: ref.id, details: { work_types } });
  res.json({ ok: true });
}));

/* ---------- Client groups given to staff ---------- */

masterRouter.get('/client-sets', director, h(async (_req, res) => {
  res.json((await query<ClientSetDoc>(C.clientSets)).sort((a, b) => a.name.localeCompare(b.name)));
}));

masterRouter.post('/client-sets', director, h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(80).min(2) }), req.body);
  const doc: ClientSetDoc = { id: newId(), name, company_ids: [], member_ids: [], created_at: now(), created_by: req.user!.id };
  await db.collection(C.clientSets).doc(doc.id).set(doc);
  await auditReq(req, { action: 'client_set.created', objectType: 'client_set', objectId: doc.id, details: { name } });
  res.status(201).json(doc);
}));

masterRouter.put('/client-sets/:id', director, h(async (req, res) => {
  const b = parse(z.object({ name: zText(80).min(2).optional(), company_ids: ids.optional(), member_ids: ids.optional() }), req.body);
  const ref = db.collection(C.clientSets).doc(String(req.params.id));
  if (!(await ref.get()).exists) throw new HttpError(404, 'Not found.');
  if (b.company_ids) await checkCompanies(b.company_ids);
  if (b.member_ids) {
    const staff = new Set((await query<UserDoc>(C.users)).filter((u) => u.role === 'employee' || u.role === 'manager').map((u) => u.id));
    if (!b.member_ids.every((id) => staff.has(id))) throw new HttpError(400, 'Only employees and managers can be given a group.');
  }
  await ref.update(Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
  await auditReq(req, { action: 'client_set.updated', objectType: 'client_set', objectId: ref.id, details: b });
  res.json({ ok: true });
}));

masterRouter.delete('/client-sets/:id', director, h(async (req, res) => {
  const ref = db.collection(C.clientSets).doc(String(req.params.id));
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError(404, 'Not found.');
  await ref.delete();
  await auditReq(req, { action: 'client_set.deleted', objectType: 'client_set', objectId: ref.id, details: { name: snap.data()!.name } });
  res.json({ ok: true });
}));

/* ---------- Clients ticked per employee ---------- */

/** Clients ticked for an employee or a manager; for a manager also whether they see every client (`all_clients`). */
masterRouter.put('/users/:id/clients', director, h(async (req, res) => {
  const { company_ids, all_clients } = parse(z.object({ company_ids: ids, all_clients: z.boolean().optional() }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u || (u.role !== 'employee' && u.role !== 'manager')) throw new HttpError(404, 'Not found.');
  await checkCompanies(company_ids);
  await ref.update({ client_ids: company_ids, ...(u.role === 'manager' && all_clients !== undefined && { all_clients }), updated_at: now() });
  await auditReq(req, { action: 'user.clients_set', objectType: 'user', objectId: ref.id, details: { clients: company_ids.length, ...(u.role === 'manager' && { all_clients: all_clients ?? u.all_clients !== false }) } });
  res.json({ ok: true });
}));

/* ---------- Designations ---------- */

masterRouter.get('/designations', director, h(async (_req, res) => {
  res.json((await query<DesignationDoc>(C.designations)).sort((a, b) => a.name.localeCompare(b.name)));
}));

async function assertNewName(name: string, exceptId?: string) {
  const taken = (await query<DesignationDoc>(C.designations)).some((d) => d.id !== exceptId && d.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new HttpError(409, `There is already a designation called ${name}.`);
}

masterRouter.post('/designations', director, h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(60).min(2) }), req.body);
  await assertNewName(name);
  const doc: DesignationDoc = { id: newId(), name, created_at: now() };
  await db.collection(C.designations).doc(doc.id).set(doc);
  await auditReq(req, { action: 'master.designation_added', objectType: 'designation', objectId: doc.id, details: { name } });
  res.status(201).json(doc);
}));

masterRouter.put('/designations/:id', director, h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(60).min(2) }), req.body);
  const ref = db.collection(C.designations).doc(String(req.params.id));
  const old = (await ref.get()).data() as DesignationDoc | undefined;
  if (!old) throw new HttpError(404, 'Not found.');
  await assertNewName(name, ref.id);
  await ref.update({ name });
  await auditReq(req, { action: 'master.designation_renamed', objectType: 'designation', objectId: ref.id, details: { from: old.name, to: name } });
  res.json({ ok: true });
}));

masterRouter.delete('/designations/:id', director, h(async (req, res) => {
  const ref = db.collection(C.designations).doc(String(req.params.id));
  const old = (await ref.get()).data() as DesignationDoc | undefined;
  if (!old) throw new HttpError(404, 'Not found.');
  const holders = await query<UserDoc>(C.users, { where: [['designation_id', '==', ref.id]] });
  const batch = db.batch();
  batch.delete(ref);
  holders.forEach((u) => batch.update(db.collection(C.users).doc(u.id), { designation_id: null, updated_at: now() }));
  await batch.commit();
  await auditReq(req, { action: 'master.designation_removed', objectType: 'designation', objectId: ref.id, details: { name: old.name, staff: holders.length } });
  res.json({ ok: true });
}));

/** Give a staff member a designation, or change or clear it. */
masterRouter.put('/users/:id/designation', director, h(async (req, res) => {
  const { designation_id } = parse(z.object({ designation_id: zId.nullable() }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u || u.role === 'client') throw new HttpError(404, 'Not found.');
  if (designation_id && !(await db.collection(C.designations).doc(designation_id).get()).exists) throw new HttpError(400, 'Unknown designation.');
  await ref.update({ designation_id, updated_at: now() });
  await auditReq(req, { action: 'user.designation_set', objectType: 'user', objectId: ref.id, details: { from: u.designation_id ?? null, to: designation_id } });
  res.json({ ok: true });
}));

/* ---------- Roles and file rights ---------- */

/** Everyone who signs in, with their role and file rights (custom = the director changed them from the role's default). */
masterRouter.get('/rights', director, h(async (_req, res) => {
  const [users, groups] = await Promise.all([query<UserDoc>(C.users), query<ClientGroupDoc>(C.clientGroups)]);
  const group = new Map(groups.map((g) => [g.id, g.name]));
  res.json(users.sort((a, b) => a.name.localeCompare(b.name)).map((u) => ({
    id: u.id, name: u.name, role: u.role, status: u.status, email: u.email, username: u.username ?? null,
    group_name: u.client_group_id ? group.get(u.client_group_id) ?? '' : null,
    rights: rightsOf(u), custom: u.role !== 'director' && !!u.rights,
  })));
}));

/** Sets a person's file rights, or `null` to go back to their role's default. Directors always keep every right. */
masterRouter.put('/users/:id/rights', director, h(async (req, res) => {
  const rights = parse(z.object({ rights: z.object(Object.fromEntries(RIGHTS.map((r) => [r, z.boolean()])) as Record<(typeof RIGHTS)[number], z.ZodBoolean>).nullable() }), req.body).rights;
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u) throw new HttpError(404, 'Not found.');
  if (u.role === 'director') throw new HttpError(400, 'Directors always have every right.');
  // The role's default is stored as "no custom rights", so a later change to the defaults reaches them.
  const same = rights && RIGHTS.every((r) => rights[r] === ROLE_RIGHTS[u.role][r] || (u.role === 'client' && (r === 'edit' || r === 'move' || r === 'deleteFolder')));
  await ref.update({ rights: same ? null : rights, updated_at: now() });
  await auditReq(req, { action: 'user.rights_set', objectType: 'user', objectId: ref.id, details: { rights: same ? 'role default' : rights } });
  res.json({ ok: true, rights: rightsOf({ role: u.role, rights: same ? null : rights }) });
}));

/** Changes a staff member's role. Their file rights go back to the new role's default. */
masterRouter.put('/users/:id/role', director, h(async (req, res) => {
  const { role } = parse(z.object({ role: z.enum(['director', 'manager', 'employee']) }), req.body);
  const ref = db.collection(C.users).doc(String(req.params.id));
  const u = (await ref.get()).data() as UserDoc | undefined;
  if (!u || u.role === 'client') throw new HttpError(404, 'Not found.'); // a client login is not made staff here
  if (u.id === req.user!.id) throw new HttpError(400, 'You cannot change your own role.'); // so there is always a director
  if (u.role === role) return res.json({ ok: true });
  await ref.update({ role, rights: null, updated_at: now() });
  await auditReq(req, { action: 'user.role_changed', objectType: 'user', objectId: ref.id, details: { from: u.role, to: role } });
  res.json({ ok: true });
}));
