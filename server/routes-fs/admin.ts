import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.ts';
import { zEmail, zGstin, zId, zMobile, zName, zPan, zText, zUsername } from '../shared.ts';
import { passwordProblem } from '../security/crypto.ts';
import { assertCompany, companyScope, inScope, seesEveryClient, userNames } from '../firestore/authz.ts';
import { approveCompany, archiveCompany, gstinsOf, moveCompanyToGroup } from '../firestore/clients.ts';
import { gated } from '../firestore/approvals.ts';
import { db } from '../firestore/client.ts';
import { HttpError, auditReq, h, parse, requireAuth, requireRole, type SessionUser } from '../firestore/http.ts';
import { endAllSessions } from '../firestore/sessions.ts';
import { getSettings, setSetting } from '../firestore/settings.ts';
import { getById, newId, now, query } from '../firestore/store.ts';
import { FolderExistsError, addCategory, listCategories, segment, type DocumentDoc } from '../firestore/documents.ts';
import { checkPassword } from '../firestore/firebase-auth.ts';
import {
  UniquenessError, ackMonitoringNotice, createClientLogin, createStaffLogin, getUserById, groupsOf, loginsOfGroup, setExtraGroup, setUserStatus,
  updateLoginDetails, updatePassword,
} from '../firestore/users.ts';
import { C, CONSTITUTIONS, type AccessGrantDoc, type ClientGroupDoc, type CompanyDoc, type DesignationDoc, type TaskDoc, type UserDoc } from '../firestore/types.ts';
import { OPEN_STATUSES } from '../firestore/tasks.ts';

export const adminRouter = Router();

const duplicate = (e: unknown, msg: string) => { if (e instanceof UniquenessError) throw new HttpError(409, msg); throw e; };

/* ---------- Staff users ---------- */

adminRouter.get('/users', requireRole('director', 'manager', 'employee'), h(async (req, res) => {
  const ROLE_ORDER = ['director', 'employee', 'manager']; // alphabetical, as the SQLite build sorts
  const titles = new Map((await query<DesignationDoc>(C.designations)).map((d) => [d.id, d.name]));
  const rows = (await query<UserDoc>(C.users))
    .filter((u) => u.role !== 'client' && (req.user!.role === 'director' || u.status === 'active'))
    .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.name.localeCompare(b.name))
    .map(({ id, role, name, email, mobile, status, created_at, client_ids, designation_id, all_clients, username, super_admin }) => ({
      id, role, name, email, mobile, status, created_at, username: username ?? null, super_admin: !!super_admin,
      designation_id: designation_id ?? null, designation: (designation_id && titles.get(designation_id)) || null,
      client_ids: client_ids ?? [], ...((role === 'manager' || role === 'director') && { all_clients: seesEveryClient({ role, all_clients, super_admin }) }),
    }));
  // Employees only need to name a client's relationship manager.
  if (req.user!.role === 'employee') {
    return res.json(rows.filter((u) => u.role !== 'employee').map(({ id, role, name, status }) => ({ id, role, name, status })));
  }
  res.json(rows);
}));

const newStaff = z.object({
  name: zName(120).pipe(z.string().min(2)),
  role: z.enum(['super_admin', 'director', 'manager', 'employee']),
  email: zEmail,
  mobile: zMobile,
  password: z.string().min(12).max(200),
  username: zUsername.optional().or(z.literal('').transform(() => undefined)),
});

adminRouter.post('/users', requireRole('director', 'manager'), h(async (req, res) => {
  const b = parse(newStaff, req.body);
  if (req.user!.role === 'manager' && b.role !== 'employee') throw new HttpError(403, 'Managers can only add employees.');
  if (b.role === 'super_admin' && !req.user!.super_admin) throw new HttpError(403, 'Only a super admin can add a super admin.', 'forbidden');
  const problem = passwordProblem(b.password);
  if (problem) throw new HttpError(400, problem);
  const { id: userId, username } = await createStaffLogin({ ...b, role: b.role === 'super_admin' ? 'director' : b.role, createdBy: req.user!.id })
    .catch((e) => duplicate(e, 'This username is taken. Choose another.'));
  if (b.role === 'super_admin') await db.collection(C.users).doc(userId).update({ super_admin: true });
  await auditReq(req, { action: 'user.created', objectType: 'user', objectId: userId, details: { role: b.role, username } });
  res.status(201).json({ id: userId, username });
}));

/**
 * The login someone may manage: super admins any; directors any staff login; directors and managers the client logins
 * of their clients.
 * 404 otherwise, so a login out of reach looks the same as one that does not exist.
 */
async function manageableLogin(u: SessionUser, id: string): Promise<UserDoc> {
  const target = await getUserById(id);
  if (!target) throw new HttpError(404, 'Not found.');
  if (target.super_admin && !u.super_admin) throw new HttpError(403, 'Only a super admin can change a super admin\'s login.', 'forbidden');
  if (u.super_admin || (u.role === 'director' && target.role !== 'client')) return target;
  if (target.role !== 'client') throw new HttpError(404, 'Not found.');
  for (const g of groupsOf(target)) if (await assertGroupInScope(u, g).then(() => true, () => false)) return target;
  throw new HttpError(404, 'Not found.');
}

/** Turns a login off or on: staff by a director; client logins by a director or the client's manager. */
adminRouter.patch('/users/:id/status', requireRole('director', 'manager'), h(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['active', 'disabled']) }), req.body);
  const target = await manageableLogin(req.user!, String(req.params.id));
  if (target.id === req.user!.id) throw new HttpError(400, 'You cannot disable your own account.');
  if (status === 'active' && target.awaiting_approval) throw new HttpError(400, 'This login opens when its client is approved.');
  await setUserStatus(target.id, status);
  if (status === 'disabled') {
    await endAllSessions(target.id);
    // Disabling someone removes any document access they still hold.
    const grants = await query<AccessGrantDoc>(C.accessGrants, { where: [['employee_id', '==', target.id]] });
    await Promise.all(grants.filter((g) => g.status === 'requested' || g.status === 'granted')
      .map((g) => db.collection(C.accessGrants).doc(g.id).update({ status: 'revoked', decided_at: now() })));
  }
  await auditReq(req, { action: `user.${status === 'active' ? 'enabled' : 'disabled'}`, objectType: 'user', objectId: target.id });
  res.json({ ok: true });
}));

/**
 * Corrects a login's name, contact email, mobile or username: staff by a director; client logins by a director or the
 * client's manager. The person is signed out when their username changes, so they sign in again with the new one.
 */
adminRouter.patch('/users/:id', requireRole('director', 'manager'), h(async (req, res) => {
  const b = parse(z.object({ name: zName(120).pipe(z.string().min(2)).optional(), email: zEmail.optional(), mobile: zMobile.optional(), username: zUsername.optional() }), req.body);
  const target = await manageableLogin(req.user!, String(req.params.id));
  await updateLoginDetails(target, b).catch((e) => duplicate(e, 'This username is taken. Choose another.'));
  const renamed = !!b.username && b.username !== target.username;
  if (renamed && target.id !== req.user!.id) await endAllSessions(target.id);
  const before = { name: target.name, email: target.email, mobile: target.mobile, username: target.username ?? null };
  await auditReq(req, { action: 'user.details_changed', objectType: 'user', objectId: target.id,
    details: { before: Object.fromEntries(Object.keys(b).map((k) => [k, before[k as keyof typeof before]])), after: b } });
  res.json({ ok: true });
}));

/** Client logins, to give one of them another client group (directors and managers). */
adminRouter.get('/client-logins', requireRole('director', 'manager'), h(async (req, res) => {
  const [users, groups] = await Promise.all([query<UserDoc>(C.users, { where: [['role', '==', 'client']] }), query<ClientGroupDoc>(C.clientGroups)]);
  const name = new Map(groups.map((g) => [g.id, g.name]));
  const scope = await companyScope(req.user!);
  const mine = scope ? new Set((await query<CompanyDoc>(C.companies)).filter((c) => scope.includes(c.id)).map((c) => c.group_id)) : null;
  res.json(users.filter((u) => !mine || groupsOf(u).some((g) => mine.has(g))).sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ id: u.id, name: u.name, username: u.username ?? null, email: u.email, status: u.status, groups: groupsOf(u).map((g) => name.get(g) ?? '') })));
}));

/** Lets an existing client login also open this client group, or takes that away (never its own group). */
adminRouter.put('/clients/:groupId/users/:userId/access', requireRole('director', 'manager'), h(async (req, res) => {
  const { on } = parse(z.object({ on: z.boolean() }), req.body);
  const group = await getById<ClientGroupDoc>(C.clientGroups, String(req.params.groupId));
  if (!group) throw new HttpError(404, 'Not found.');
  await assertGroupInScope(req.user!, group.id);
  const target = await manageableLogin(req.user!, String(req.params.userId));
  if (target.role !== 'client') throw new HttpError(400, 'Only client logins can be given a client group.');
  if (target.client_group_id === group.id) throw new HttpError(400, on ? 'This login already belongs to this client group.' : 'A login cannot lose its own client group. Disable it instead.');
  await setExtraGroup(target.id, group.id, on);
  if (!on) await endAllSessions(target.id); // takes effect at once
  await auditReq(req, { action: on ? 'user.group_given' : 'user.group_removed', objectType: 'user', objectId: target.id, details: { group_id: group.id, group: group.name } });
  res.json({ ok: true });
}));

// Each try checks the current password, so it is limited like sign-in.
const passwordLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });

/** Anyone signed in changes their own password; clients too while they sign in with one (one-time codes off). */
adminRouter.post('/me/password', requireAuth, passwordLimiter, h(async (req, res) => {
  const b = parse(z.object({ current: z.string().max(200), next: z.string().max(200) }), req.body);
  if (req.user!.role === 'client' && config.otpProvider !== 'off') throw new HttpError(400, 'Clients sign in with a one-time code.');
  if (!(await checkPassword(await getUserById(req.user!.id), b.current))) throw new HttpError(400, 'Current password is incorrect.');
  const problem = passwordProblem(b.next);
  if (problem) throw new HttpError(400, problem);
  await updatePassword(req.user!.id, b.next);
  await endAllSessions(req.user!.id, req.sessionHash); // sign out every other device
  await auditReq(req, { action: 'user.password_changed', objectType: 'user', objectId: req.user!.id });
  res.json({ ok: true });
}));

/** Staff acknowledge, once, what the portal records about their work (DPDP Act notice to employees). */
adminRouter.post('/me/monitoring-ack', requireRole('director', 'manager', 'employee'), h(async (req, res) => {
  await ackMonitoringNotice(req.user!.id);
  await auditReq(req, { action: 'privacy.monitoring_notice_ack', objectType: 'user', objectId: req.user!.id });
  res.json({ ok: true });
}));

/* ---------- Clients and companies ---------- */

const optional = <T extends z.ZodType>(s: T) => s.optional().or(z.literal('').transform(() => undefined));
const companyFields = z.object({
  legal_name: zName(200).pipe(z.string().min(2)),
  pan: optional(zPan),
  gstin: optional(zGstin),
  /** More registrations, one per state. Together with `gstin` they make the client's list. */
  gstins: z.array(zGstin).max(40).optional(),
  tally_name: zText(200).optional(),
  manager_id: zId.optional(),
  constitution: z.enum(CONSTITUTIONS).optional(),
});
// Firebase accounts are email-based, so every login needs one.
const contactFields = z.object({
  name: zName(120).pipe(z.string().min(2)), mobile: zMobile, email: zEmail, password: z.string().max(200).optional(),
  username: zUsername.optional().or(z.literal('').transform(() => undefined)), // made from the email when left out
});

/**
 * A client is added once: no other client may have the same name (it is also the client's bucket folder) or GST number.
 * Deleted clients do not count, so one can be added again.
 */
// shortcut: check-then-write, so two simultaneous creates could both pass; reserve the name in a transaction if that ever matters.
async function checkNotExisting(legalName: string | null, gstins: string[], exceptId?: string) {
  const all = (await query<CompanyDoc>(C.companies)).filter((c) => c.id !== exceptId);
  const folder = legalName && segment(legalName).toLowerCase();
  const sameName = folder && all.find((c) => segment(c.legal_name).toLowerCase() === folder);
  if (sameName) throw new HttpError(409, `This client already exists: ${sameName.legal_name}.`);
  for (const g of gstins) {
    const sameGst = all.find((c) => gstinsOf(c).includes(g));
    if (sameGst) throw new HttpError(409, `A client with the GST number ${g} already exists: ${sameGst.legal_name}.`);
  }
}

/** The GSTINs given for a client, first one first, without repeats. */
const gstList = (b: { gstin?: string; gstins?: string[] }) => [...new Set([b.gstin, ...(b.gstins ?? [])].filter((g): g is string => !!g))];

/** While OTP is off a client signs in with the password the firm sets, so it is required and must be strong. */
function clientPassword(pw: string | undefined): string | undefined {
  if (config.otpProvider !== 'off') return undefined;
  const problem = pw ? passwordProblem(pw) : 'Set a password for the client to sign in with.';
  if (problem) throw new HttpError(400, problem);
  return pw;
}

/** 404 unless the user may see at least one company in the client group. */
async function assertGroupInScope(u: SessionUser, groupId: string) {
  const scope = await companyScope(u);
  if (!scope) return;
  const companies = await query<CompanyDoc>(C.companies, { where: [['group_id', '==', groupId]] });
  if (!companies.some((c) => scope.includes(c.id))) throw new HttpError(404, 'Not found.');
}

async function checkManager(managerId: string | undefined) {
  if (!managerId) return;
  const m = await getUserById(managerId);
  if (!m || !['manager', 'director'].includes(m.role) || m.status !== 'active') throw new HttpError(400, 'Assigned manager not found.');
}

const zWorkTypes = z.array(z.string().max(80)).max(50).optional().transform((a) => [...new Set(a ?? [])]);
async function checkWorkTypes(ids: string[]) {
  if (!ids.length) return;
  const known = new Set((await query<{ id: string }>(C.workTypes)).map((w) => w.id));
  if (!ids.every((w) => known.has(w))) throw new HttpError(400, 'Unknown work type.');
}

const companyDoc = (id: string, groupId: string, b: z.infer<typeof companyFields>, managerId: string | undefined, by: string): CompanyDoc => ({
  id, group_id: groupId, legal_name: b.legal_name, pan: b.pan ?? null, gstin: gstList(b)[0] ?? null, gstins: gstList(b),
  tally_name: b.tally_name ?? null, manager_id: managerId ?? null, created_at: now(), created_by: by, constitution: b.constitution ?? null,
});

adminRouter.post('/clients', requireRole('director', 'manager', 'employee'), h(async (req, res) => {
  // No contact = a client whose files the firm keeps without giving them a portal login (one can be added later).
  const b = parse(z.object({
    // A client group needs two firms, so a new client is never one: it starts on its own, named after the firm.
    group_name: zName(200).optional(), company: companyFields, contact: contactFields.optional(),
    work_types: zWorkTypes,
  }), req.body);
  const managerId = b.company.manager_id ?? (req.user!.role === 'manager' ? req.user!.id : undefined);
  // Without one, no manager could see a client an employee added.
  if (req.user!.role === 'employee' && !managerId) throw new HttpError(400, 'Choose a relationship manager.');
  await checkManager(managerId);
  await checkNotExisting(b.company.legal_name, gstList(b.company));
  const contact = b.contact;
  const password = contact ? clientPassword(contact.password) : undefined;
  await checkWorkTypes(b.work_types);
  const groupId = newId(), companyId = newId();
  // The login first: it is the step that can fail (a username already taken), before anything else is written.
  const login = contact
    ? await createClientLogin({ name: contact.name, mobile: contact.mobile, email: contact.email, username: contact.username, clientGroupId: groupId, createdBy: req.user!.id, password })
      .catch((e) => duplicate(e, 'This username is taken. Choose another.'))
    : null;
  const userId = login?.id ?? null;
  // An employee's new client waits for its manager or a director; its login stays off until then.
  const pending = req.user!.role === 'employee';
  if (pending && userId) {
    await setUserStatus(userId, 'disabled');
    await db.collection(C.users).doc(userId).update({ awaiting_approval: true });
  }
  const batch = db.batch();
  batch.set(db.collection(C.clientGroups).doc(groupId), { id: groupId, name: b.company.legal_name, created_at: now(), created_by: req.user!.id } satisfies ClientGroupDoc);
  batch.set(db.collection(C.companies).doc(companyId), { ...companyDoc(companyId, groupId, b.company, managerId, req.user!.id), work_types: b.work_types, ...(pending && { approval: 'pending' as const }) });
  await batch.commit();
  await auditReq(req, { action: 'client.created', objectType: 'client_group', objectId: groupId, companyId, details: { login: !!contact, work_types: b.work_types, pending } });
  res.status(201).json({ groupId, companyId, userId, username: login?.username ?? null, pending });
}));

/**
 * Adds another firm to a client group: the group's logins open it too, so one login serves all its firms.
 * It changes a client group, so a super admin approves it unless one asked.
 */
adminRouter.post('/clients/:groupId/companies', gated('client_group.add_firm', ['director', 'manager'], async (req) => {
  const b = parse(companyFields.extend({ work_types: zWorkTypes }), req.body);
  await checkWorkTypes(b.work_types);
  const group = await getById<ClientGroupDoc>(C.clientGroups, String(req.params.groupId));
  if (!group) throw new HttpError(404, 'Not found.');
  if (req.user!.role === 'manager' && !req.user!.super_admin) {
    const mine = await query<CompanyDoc>(C.companies, { where: [['group_id', '==', group.id], ['manager_id', '==', req.user!.id]], limit: 1 });
    if (!mine.length) throw new HttpError(404, 'Not found.');
  } else await assertGroupInScope(req.user!, group.id); // a director limited to some clients
  const managerId = b.manager_id ?? (req.user!.role === 'manager' ? req.user!.id : undefined);
  await checkManager(managerId);
  await checkNotExisting(b.legal_name, gstList(b));
  return { label: `Add a new firm “${b.legal_name}” to the client group “${group.name}”`, status: 201, commit: async () => {
    await checkNotExisting(b.legal_name, gstList(b));
    const companyId = newId();
    await db.collection(C.companies).doc(companyId).set({ ...companyDoc(companyId, group.id, b, managerId, req.user!.id), work_types: b.work_types });
    await auditReq(req, { action: 'company.created', objectType: 'company', objectId: companyId, companyId, details: { group: group.name } });
    return { id: companyId };
  } };
}));

/**
 * Makes a client group from two or more existing firms, so one login opens them all. Each firm leaves its old group;
 * a group emptied this way brings its logins along (as when moving a firm).
 */
adminRouter.post('/client-groups', gated('client_group.create', ['director', 'manager'], async (req) => {
  const b = parse(z.object({ name: zName(200).pipe(z.string().min(2)), company_ids: z.array(zId).max(200).transform((a) => [...new Set(a)]) }), req.body);
  if (b.company_ids.length < 2) throw new HttpError(400, 'A client group needs at least two clients.');
  const firms = await Promise.all(b.company_ids.map((id) => assertCompany(req.user!, id)));
  return { label: `Make the client group “${b.name}” from ${firms.map((f) => f.legal_name).join(', ')}`, status: 201, commit: async () => {
    const groupId = newId();
    await db.collection(C.clientGroups).doc(groupId).set({ id: groupId, name: b.name, created_at: now(), created_by: req.user!.id } satisfies ClientGroupDoc);
    // Fresh copies: moving one firm can rename or empty the group another firm is in.
    for (const id of b.company_ids) {
      const c = await getById<CompanyDoc>(C.companies, id);
      if (c) await moveCompanyToGroup(c, groupId);
    }
    await auditReq(req, { action: 'client_group.created', objectType: 'client_group', objectId: groupId, details: { name: b.name, firms: firms.map((f) => f.legal_name) } });
    return { id: groupId };
  } };
}));

adminRouter.post('/clients/:groupId/users', requireRole('director', 'manager'), h(async (req, res) => {
  const b = parse(contactFields, req.body);
  const group = await getById<ClientGroupDoc>(C.clientGroups, String(req.params.groupId));
  if (!group) throw new HttpError(404, 'Not found.');
  await assertGroupInScope(req.user!, group.id);
  const password = clientPassword(b.password);
  const { id: userId, username } = await createClientLogin({ name: b.name, mobile: b.mobile, email: b.email, username: b.username, clientGroupId: group.id, createdBy: req.user!.id, password })
    .catch((e) => duplicate(e, 'This username is taken. Choose another.'));
  await auditReq(req, { action: 'client.user_added', objectType: 'user', objectId: userId, details: { username } });
  res.status(201).json({ id: userId, username });
}));

/**
 * Sets or resets someone's sign-in password and signs them out everywhere: directors for any staff or client login,
 * managers for their clients' logins. Nobody resets their own here; that needs the current password (/me/password).
 */
adminRouter.post('/users/:id/password', requireRole('director', 'manager'), h(async (req, res) => {
  const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
  if (req.params.id === req.user!.id) throw new HttpError(400, 'Change your own password from your account menu; it asks for the current one.');
  const target = await manageableLogin(req.user!, String(req.params.id));
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(400, problem);
  await updatePassword(target.id, password);
  await endAllSessions(target.id);
  await auditReq(req, { action: 'user.password_set', objectType: 'user', objectId: target.id });
  res.json({ ok: true });
}));

/** The client's manager or a director approves a client an employee added, or turns it down (it is then removed). */
adminRouter.post('/companies/:id/approval', requireRole('director', 'manager'), h(async (req, res) => {
  const { decision } = parse(z.object({ decision: z.enum(['approve', 'reject']) }), req.body);
  const c = await getById<CompanyDoc>(C.companies, String(req.params.id));
  if (!c || !(await inScope(req.user!, c.id))) throw new HttpError(404, 'Not found.');
  if (c.approval !== 'pending') throw new HttpError(409, 'This client is not waiting for approval.');
  if (req.user!.role === 'manager' && c.manager_id !== req.user!.id) throw new HttpError(403, 'Only this client\'s manager or a director can decide.');
  if (decision === 'approve') await approveCompany(c, req.user!.id);
  else await archiveCompany(c, req.user!.id, 'not_approved');
  await auditReq(req, { action: decision === 'approve' ? 'client.approved' : 'client.rejected', objectType: 'company', objectId: c.id, companyId: c.id, details: { name: c.legal_name } });
  res.json({ ok: true });
}));

/** Directors and managers keep a client's GST registrations, one per state; the first is the main one. */
adminRouter.put('/companies/:id/gstins', requireRole('director', 'manager'), h(async (req, res) => {
  const c = await assertCompany(req.user!, String(req.params.id));
  const gstins = [...new Set(parse(z.object({ gstins: z.array(zGstin).max(40) }), req.body).gstins)];
  await checkNotExisting(null, gstins, c.id);
  await db.collection(C.companies).doc(c.id).update({ gstins, gstin: gstins[0] ?? null });
  await auditReq(req, { action: 'company.gstins_set', objectType: 'company', objectId: c.id, companyId: c.id, details: { before: gstinsOf(c), after: gstins } });
  res.json({ ok: true, gstins });
}));

/** Directors and managers set or change a client's constitution (null clears it). */
adminRouter.put('/companies/:id/constitution', requireRole('director', 'manager'), h(async (req, res) => {
  const c = await assertCompany(req.user!, String(req.params.id));
  const { constitution } = parse(z.object({ constitution: z.enum(CONSTITUTIONS).nullable() }), req.body);
  await db.collection(C.companies).doc(c.id).update({ constitution });
  await auditReq(req, { action: 'company.constitution_set', objectType: 'company', objectId: c.id, companyId: c.id, details: { before: c.constitution ?? null, after: constitution } });
  res.json({ ok: true, constitution });
}));

/**
 * Puts a firm under another client group, so that group's single login sees it (one login for all of an owner's firms).
 * Directors, or the manager of the firm who can also see the new group.
 */
adminRouter.put('/companies/:id/group', gated('client_group.move_firm', ['director', 'manager'], async (req) => {
  const c = await assertCompany(req.user!, String(req.params.id));
  const { group_id } = parse(z.object({ group_id: zId }), req.body);
  if (group_id === c.group_id) throw new HttpError(400, 'The client is already in that group.');
  const [from, to] = await Promise.all([getById<ClientGroupDoc>(C.clientGroups, c.group_id), getById<ClientGroupDoc>(C.clientGroups, group_id)]);
  if (!to) throw new HttpError(404, 'Not found.');
  await assertGroupInScope(req.user!, to.id);
  return { label: `Move ${c.legal_name} from “${from?.name ?? '—'}” into the client group “${to.name}”`, commit: async () => {
    await moveCompanyToGroup(c, to.id);
    await auditReq(req, { action: 'company.group_changed', objectType: 'company', objectId: c.id, companyId: c.id, details: { from: from?.name ?? null, to: to.name } });
    return { ok: true };
  } };
}));

/** The director deletes a client. Its files are kept, encrypted and out of reach, for the legal retention period. */
adminRouter.delete('/companies/:id', requireRole('director'), h(async (req, res) => {
  const c = await getById<CompanyDoc>(C.companies, String(req.params.id));
  if (!c) throw new HttpError(404, 'Not found.');
  await archiveCompany(c, req.user!.id, 'deleted');
  await auditReq(req, { action: 'client.deleted', objectType: 'company', objectId: c.id, companyId: c.id, details: { name: c.legal_name, gstin: c.gstin } });
  res.json({ ok: true });
}));

adminRouter.get('/companies', requireAuth, h(async (req, res) => {
  const u = req.user!;
  const scope = await companyScope(u);
  const [companies, groups] = await Promise.all([
    query<CompanyDoc>(C.companies),
    query<ClientGroupDoc>(C.clientGroups),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const visible = companies.filter((c) => !scope || scope.includes(c.id))
    .map((c) => ({ ...c, group_name: groupName.get(c.group_id) ?? '' }))
    .sort((a, b) => a.group_name.localeCompare(b.group_name) || a.legal_name.localeCompare(b.legal_name));
  // Clients and employees do not need internal fields.
  if (u.role === 'client' || u.role === 'employee') {
    return res.json(visible.map((c) => ({ id: c.id, legal_name: c.legal_name, group_id: c.group_id, group_name: c.group_name, gstin: c.gstin, gstins: gstinsOf(c), ...(u.role === 'employee' && { work_types: c.work_types ?? [], approval: c.approval ?? null, constitution: c.constitution ?? null }) })));
  }
  const [users, pendingDocs, openTasks] = await Promise.all([
    userNames(),
    query<DocumentDoc>(C.documents, { where: [['review_status', '==', 'pending'], ['deleted_at', '==', null]] }),
    query<TaskDoc>(C.tasks, { where: [['status', 'in', OPEN_STATUSES]] }),
  ]);
  const count = (rows: { company_id: string }[], id: string) => rows.filter((r) => r.company_id === id).length;
  res.json(visible.map((c) => ({
    id: c.id, legal_name: c.legal_name, pan: c.pan, gstin: c.gstin, gstins: gstinsOf(c), tally_name: c.tally_name, group_id: c.group_id,
    group_name: c.group_name, manager_id: c.manager_id, manager_name: c.manager_id ? users.get(c.manager_id)?.name ?? null : null,
    pending_docs: count(pendingDocs, c.id), open_tasks: count(openTasks, c.id), work_types: c.work_types ?? [],
    approval: c.approval ?? null, added_by: c.created_by ? users.get(c.created_by)?.name ?? null : null, constitution: c.constitution ?? null,
  })));
}));

adminRouter.get('/companies/:id', requireRole('director', 'manager'), h(async (req, res) => {
  const c = await assertCompany(req.user!, String(req.params.id));
  const [group, manager, contacts] = await Promise.all([
    getById<ClientGroupDoc>(C.clientGroups, c.group_id),
    c.manager_id ? getUserById(c.manager_id) : undefined,
    loginsOfGroup(c.group_id),
  ]);
  res.json({
    company: { ...c, gstins: gstinsOf(c), group_name: group?.name ?? '', manager_name: manager?.name ?? null },
    contacts: contacts.sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name, mobile, email, status, username, linked }) => ({ id, name, mobile, email, status, username: username ?? null, linked })),
  });
}));

/** A new document-type folder for every client, such as Bookkeeping. Any staff member (clients make folders inside these). */
adminRouter.post('/categories', requireRole('director', 'manager', 'employee'), h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(60).min(2) }), req.body);
  const cat = await addCategory(name).catch((e) => { throw e instanceof FolderExistsError ? new HttpError(409, e.message) : e; });
  await auditReq(req, { action: 'category.created', objectType: 'category', objectId: cat.id, details: { name } });
  res.status(201).json({ id: cat.id, name: cat.name });
}));

adminRouter.get('/categories', requireAuth, h(async (_req, res) => {
  res.json((await listCategories()).map(({ id, name }) => ({ id, name })));
}));

/* ---------- Settings ---------- */

const SETTING_KEYS = ['firm_name', 'grievance_officer_name', 'grievance_officer_email', 'grievance_officer_phone',
  'privacy_notice_version', 'dpdp_response_days'] as const;

adminRouter.get('/settings', requireRole('director'), h(async (_req, res) => {
  res.json(await getSettings([...SETTING_KEYS]));
}));

adminRouter.patch('/settings', requireRole('director'), h(async (req, res) => {
  const b = parse(z.object(Object.fromEntries(SETTING_KEYS.map((k) => [k, zText(200).optional()]))), req.body) as Record<string, string | undefined>;
  const changed = SETTING_KEYS.filter((k) => b[k] !== undefined);
  await Promise.all(changed.map((k) => setSetting(k, b[k]!)));
  // A new notice version makes every client accept the notice again on next sign-in.
  await auditReq(req, { action: 'settings.updated', details: { changed } });
  res.json({ ok: true });
}));
