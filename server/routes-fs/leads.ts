import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { zDate, zEmail, zId, zMobile, zName, zText } from '../shared.ts';
import { db } from '../firestore/client.ts';
import { HttpError, auditReq, h, parse } from '../firestore/http.ts';
import { FieldValue, getById, newId, now, query } from '../firestore/store.ts';
import { C, LEAD_STATUSES, type LeadDoc, type LeadFollowup, type UserDoc } from '../firestore/types.ts';

/**
 * Leads: prospective clients and their follow-ups. Directors and managers manage them and choose which employees may
 * see (view) or also add and update (edit) leads. Clients never reach any of it.
 */
export const leadsRouter = Router();

const LEVEL = { view: 1, edit: 2, manage: 3 } as const;
const need = (level: keyof typeof LEVEL) => (req: Request, _res: Response, next: NextFunction) => {
  const has = req.user?.leads;
  if (!req.user) return next(new HttpError(401, 'Please sign in.', 'unauthenticated'));
  if (!has || LEVEL[has] < LEVEL[level]) return next(new HttpError(403, level === 'view' ? 'Leads have not been shared with you.' : 'You can only view leads.', 'forbidden'));
  next();
};

const optional = <T extends z.ZodType>(t: T) => z.union([z.literal('').transform(() => null), t.nullable()]).optional();
const leadBody = z.object({
  name: zName(200).pipe(z.string().min(2, 'Write the lead\'s name.')),
  contact_person: optional(zName(120)), mobile: optional(zMobile), email: optional(zEmail), city: optional(zText(80)),
  service: zText(120).min(2, 'Choose or write the service they want.'),
  source: optional(zText(120)),
  status: z.enum(LEAD_STATUSES).default('new'),
  value: z.number().nonnegative().max(1e11).nullable().optional(),
  assigned_to: zId.nullable().optional(),
  start_date: zDate, next_followup: optional(zDate), close_date: optional(zDate),
  notes: optional(zText(5000)),
});
type LeadBody = z.infer<typeof leadBody>;

const ref = (id: string) => db.collection(C.leads).doc(id);
async function getLead(id: string) {
  const l = await getById<LeadDoc>(C.leads, id);
  if (!l) throw new HttpError(404, 'Not found.');
  return l;
}
/** A lead can be given to a director, a manager, or an employee the leads are shared with for editing. */
async function checkAssignee(id: string | null | undefined) {
  if (!id) return;
  const u = await getById<UserDoc>(C.users, id);
  const ok = u && u.status === 'active' && (u.role === 'director' || u.role === 'manager' || (u.role === 'employee' && u.leads === 'edit'));
  if (!ok) throw new HttpError(400, 'Leads can be given only to directors, managers, or staff the leads are shared with for editing.');
}
const fields = (b: LeadBody) => ({
  name: b.name, contact_person: b.contact_person ?? null, mobile: b.mobile ?? null, email: b.email ?? null, city: b.city ?? null,
  service: b.service, source: b.source ?? null, status: b.status, value: b.value ?? null, assigned_to: b.assigned_to ?? null,
  start_date: b.start_date, next_followup: b.next_followup ?? null, close_date: b.close_date ?? null, notes: b.notes ?? null,
});
function datesProblem(b: LeadBody) {
  if (b.close_date && b.close_date < b.start_date) return 'The closing date cannot be before the starting date.';
  if (b.next_followup && b.next_followup < b.start_date) return 'The follow-up date cannot be before the starting date.';
  return null;
}

leadsRouter.get('/leads', need('view'), h(async (_req, res) => {
  const [leads, users] = await Promise.all([query<LeadDoc>(C.leads), query<UserDoc>(C.users)]);
  const name = new Map(users.map((u) => [u.id, u.name]));
  res.json(leads.sort((a, b) => (a.next_followup ?? '9999').localeCompare(b.next_followup ?? '9999') || b.created_at.localeCompare(a.created_at))
    .map((l) => ({
      ...l, assigned_name: l.assigned_to ? name.get(l.assigned_to) ?? null : null, created_by_name: name.get(l.created_by) ?? null,
      followups: l.followups.map((f) => ({ ...f, by_name: name.get(f.by) ?? null })).reverse(),
    })));
}));

leadsRouter.post('/leads', need('edit'), h(async (req, res) => {
  const b = parse(leadBody, req.body);
  const problem = datesProblem(b);
  if (problem) throw new HttpError(400, problem);
  await checkAssignee(b.assigned_to);
  const at = now();
  const doc: LeadDoc = { id: newId(), ...fields(b), followups: [], created_by: req.user!.id, created_at: at, updated_by: req.user!.id, updated_at: at };
  await ref(doc.id).set(doc);
  await auditReq(req, { action: 'lead.added', objectType: 'lead', objectId: doc.id, details: { name: doc.name, service: doc.service } });
  res.status(201).json({ id: doc.id });
}));

leadsRouter.put('/leads/:id', need('edit'), h(async (req, res) => {
  const l = await getLead(String(req.params.id));
  const b = parse(leadBody, req.body);
  const problem = datesProblem(b);
  if (problem) throw new HttpError(400, problem);
  if ((b.assigned_to ?? null) !== l.assigned_to) await checkAssignee(b.assigned_to);
  await ref(l.id).update({ ...fields(b), updated_by: req.user!.id, updated_at: now() });
  await auditReq(req, { action: 'lead.changed', objectType: 'lead', objectId: l.id, details: { name: b.name, ...(b.status !== l.status && { status: { before: l.status, after: b.status } }) } });
  res.json({ ok: true });
}));

/** Records a call or meeting, and when to follow up next (which becomes the lead's next follow-up date). */
leadsRouter.post('/leads/:id/followups', need('edit'), h(async (req, res) => {
  const l = await getLead(String(req.params.id));
  const b = parse(z.object({ note: zText(2000).min(2, 'Write what happened.'), next_followup: optional(zDate) }), req.body);
  const f: LeadFollowup = { at: now(), by: req.user!.id, note: b.note, next_followup: b.next_followup ?? null };
  await ref(l.id).update({ followups: FieldValue.arrayUnion(f), next_followup: f.next_followup, ...(l.status === 'new' && { status: 'contacted' }), updated_by: req.user!.id, updated_at: f.at });
  await auditReq(req, { action: 'lead.followed_up', objectType: 'lead', objectId: l.id, details: { name: l.name, next_followup: f.next_followup } });
  res.status(201).json({ ok: true });
}));

leadsRouter.delete('/leads/:id', need('manage'), h(async (req, res) => {
  const l = await getLead(String(req.params.id));
  await ref(l.id).delete();
  await auditReq(req, { action: 'lead.removed', objectType: 'lead', objectId: l.id, details: { name: l.name } });
  res.json({ ok: true });
}));

/** Who the leads are shared with: every active employee and their level. */
leadsRouter.get('/leads/access', need('manage'), h(async (_req, res) => {
  const staff = await query<UserDoc>(C.users, { where: [['role', '==', 'employee']] });
  res.json(staff.filter((u) => u.status === 'active').sort((a, b) => a.name.localeCompare(b.name)).map((u) => ({ id: u.id, name: u.name, access: u.leads ?? null })));
}));

/** Directors and managers share the leads with an employee (view, or edit) or take that away. */
leadsRouter.put('/leads/access/:userId', need('manage'), h(async (req, res) => {
  const { access } = parse(z.object({ access: z.enum(['view', 'edit']).nullable() }), req.body);
  const u = await getById<UserDoc>(C.users, String(req.params.userId));
  if (!u || u.role !== 'employee') throw new HttpError(400, 'Leads are shared with employees; directors and managers already have them.');
  if (access !== 'edit' && (await query<LeadDoc>(C.leads, { where: [['assigned_to', '==', u.id]], limit: 1 })).length) {
    throw new HttpError(409, `${u.name} still has leads given to them. Give those to someone else first.`);
  }
  await db.collection(C.users).doc(u.id).update({ leads: access, updated_at: now() });
  await auditReq(req, { action: 'lead.access_set', objectType: 'user', objectId: u.id, details: { name: u.name, before: u.leads ?? null, after: access } });
  res.json({ ok: true });
}));
