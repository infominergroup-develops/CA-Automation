import type { Request, Response } from 'express';
import { db } from './client.ts';
import { HttpError, auditReq, h, toSessionUser } from './http.ts';
import { newId, now } from './store.ts';
import { C, type ChangeRequestDoc, type Role } from './types.ts';
import { getUserById } from './users.ts';

/**
 * Changes that only a super admin makes at once. Anyone else allowed to ask sends a change request; a super admin
 * approves it (it is then applied as the person who asked) or turns it down.
 */

/** Checks a change and says what it is; `commit` writes it. Checked again when it is approved, as things may have moved on. */
export interface Prepared { label: string; commit: () => Promise<unknown>; status?: number }
type Prepare = (req: Request) => Promise<Prepared>;

const ACTIONS = new Map<string, { roles: Role[]; prepare: Prepare }>();

const forbidden = () => new HttpError(403, 'You do not have access to this.', 'forbidden');

/** The route: `roles` may ask; a super admin's change applies at once, anyone else's waits for a super admin. */
export function gated(action: string, roles: Role[], prepare: Prepare) {
  if (ACTIONS.has(action)) throw new Error(`Duplicate gated action ${action}`);
  ACTIONS.set(action, { roles, prepare });
  return h(async (req: Request, res: Response) => {
    const u = req.user;
    if (!u) throw new HttpError(401, 'Please sign in.', 'unauthenticated');
    if (!u.super_admin && !roles.includes(u.role)) throw forbidden();
    const p = await prepare(req); // a change that would fail is refused now, not after it has waited
    if (u.super_admin) return res.status(p.status ?? 200).json(await p.commit());
    const doc: ChangeRequestDoc = {
      id: newId(), action, label: p.label, params: { ...req.params } as Record<string, string>, body: JSON.stringify(req.body ?? {}),
      requested_by: u.id, requested_by_name: u.name, created_at: now(), status: 'pending',
    };
    await db.collection(C.changeRequests).doc(doc.id).set(doc);
    await auditReq(req, { action: 'change_request.created', objectType: 'change_request', objectId: doc.id, details: { action, label: p.label } });
    res.status(202).json({ pending: true, request_id: doc.id, message: 'Sent to a super admin for approval.' });
  });
}

/** A super admin approves (applies) or rejects a waiting request. Approving runs it again as the person who asked. */
export async function decide(req: Request, id: string, decision: 'approve' | 'reject', note: string | null): Promise<void> {
  const me = req.user!;
  if (!me.super_admin) throw forbidden();
  const ref = db.collection(C.changeRequests).doc(id);
  // Claim it first, so two super admins clicking at once cannot both apply it.
  const r = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() as ChangeRequestDoc | undefined;
    if (!d) throw new HttpError(404, 'Not found.');
    if (d.status !== 'pending') throw new HttpError(409, 'This request has already been decided.');
    tx.update(ref, { status: decision === 'approve' ? 'approving' : 'rejected', decided_by: me.id, decided_by_name: me.name, decided_at: now(), note });
    return d;
  });
  if (decision === 'reject') {
    await auditReq(req, { action: 'change_request.rejected', objectType: 'change_request', objectId: id, details: { action: r.action, label: r.label, requested_by: r.requested_by } });
    return;
  }
  try {
    const entry = ACTIONS.get(r.action);
    const asker = await getUserById(r.requested_by);
    if (!entry) throw new HttpError(400, 'This kind of change is no longer supported. Reject it.');
    if (!asker || asker.status !== 'active' || !entry.roles.includes(asker.role)) throw new HttpError(400, 'The person who asked can no longer make this change. Reject it.');
    const replay = { params: r.params, body: JSON.parse(r.body), user: toSessionUser(asker), ip: req.ip, headers: {} } as unknown as Request;
    await (await entry.prepare(replay)).commit();
  } catch (e) {
    await ref.update({ status: 'pending', decided_by: null, decided_by_name: null, decided_at: null, note: null }); // still waiting; it can be rejected
    throw e;
  }
  await ref.update({ status: 'approved' });
  await auditReq(req, { action: 'change_request.approved', objectType: 'change_request', objectId: id, details: { action: r.action, label: r.label, requested_by: r.requested_by } });
}
