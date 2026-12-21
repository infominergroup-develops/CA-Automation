import { db } from './client.ts';
import { endSchedule } from './schedules.ts';
import { endAllSessions } from './sessions.ts';
import { now, query } from './store.ts';
import { TaskConflictError, cancelTask } from './tasks.ts';
import { C, type CompanyDoc, type TaskDoc, type UserDoc } from './types.ts';
import { groupsOf, loginsOfGroup, setExtraGroup, setUserStatus } from './users.ts';
import type { ScheduleDoc } from './schedules.ts';
import { HttpError } from './http.ts';

/** A client's GST registrations; older records have only the one in `gstin`. */
export const gstinsOf = (c: Pick<CompanyDoc, 'gstin' | 'gstins'>): string[] => (c.gstins?.length ? c.gstins : c.gstin ? [c.gstin] : []);

/** 400 unless the GSTIN is one of this client's registrations. */
export function checkGstin(c: CompanyDoc, gstin: string | undefined | null) {
  if (gstin && !gstinsOf(c).includes(gstin)) throw new HttpError(400, 'That GST number is not one of this client\'s registrations.');
}

/**
 * Takes a client out of the portal: deleted by a director, or not approved. The record moves to deleted_companies,
 * its open tasks are cancelled and its schedules stopped. Its files stay encrypted in the bucket for the retention
 * period; nobody can reach them, as every route looks the client up first. If its client group has no other company
 * left, the group's own logins stop as well.
 */
export async function archiveCompany(c: CompanyDoc, by: string, reason: 'deleted' | 'not_approved'): Promise<void> {
  const why = reason === 'deleted' ? 'Client deleted' : 'Client not approved';
  for (const t of await query<TaskDoc>(C.tasks, { where: [['company_id', '==', c.id]] })) {
    if (['approved', 'cancelled'].includes(t.status)) continue;
    await cancelTask(t.id, by, why).catch((e) => { if (!(e instanceof TaskConflictError)) throw e; }); // already moved on
  }
  for (const s of await query<ScheduleDoc>(C.schedules, { where: [['company_id', '==', c.id], ['active', '==', true]] })) await endSchedule(s.id, by);

  const batch = db.batch();
  batch.set(db.collection(C.deletedCompanies).doc(c.id), { ...c, deleted_at: now(), deleted_by: by, deleted_reason: reason });
  batch.delete(db.collection(C.companies).doc(c.id));
  await batch.commit();

  if (await settleGroup(c.group_id)) return;
  // The group is empty now: logins given it lose it; a login with no client left in any of its groups is turned off.
  for (const u of await loginsOfGroup(c.group_id)) {
    if (u.linked) await setExtraGroup(u.id, c.group_id, false);
    const others = groupsOf(u).filter((g) => g !== c.group_id);
    const stillHas = (await Promise.all(others.map((g) => query<CompanyDoc>(C.companies, { where: [['group_id', '==', g]], limit: 1 })))).some((r) => r.length);
    if (u.status === 'active' && !stillHas) {
      await setUserStatus(u.id, 'disabled');
      await endAllSessions(u.id);
    }
  }
}

/**
 * A client group holds at least two firms. A group left with one firm is just that firm again, so it takes the firm's
 * name. Returns whether any firm is left in the group.
 */
async function settleGroup(groupId: string): Promise<boolean> {
  const left = await query<CompanyDoc>(C.companies, { where: [['group_id', '==', groupId]], limit: 2 });
  if (left.length === 1) await db.collection(C.clientGroups).doc(groupId).update({ name: left[0].legal_name });
  return left.length > 0;
}

/**
 * Moves a client into another client group: that group's logins see it, the old group's do not. If the old group is left
 * empty, its logins come along to the new group, so nobody loses the firm they had.
 */
export async function moveCompanyToGroup(c: CompanyDoc, groupId: string): Promise<void> {
  await db.collection(C.companies).doc(c.id).update({ group_id: groupId });
  if (await settleGroup(c.group_id)) return;
  for (const u of await loginsOfGroup(c.group_id)) {
    const own = u.linked ? u.client_group_id : groupId;
    const extra = [...new Set((u.extra_group_ids ?? []).map((g) => (g === c.group_id ? groupId : g)))].filter((g) => g !== own);
    await db.collection(C.users).doc(u.id).update({ client_group_id: own, extra_group_ids: extra, updated_at: now() });
  }
}

/** Approves a client an employee added: it opens, and so do its group's logins that were waiting with it. */
export async function approveCompany(c: CompanyDoc, by: string): Promise<void> {
  await db.collection(C.companies).doc(c.id).update({ approval: null, approved_by: by, approved_at: now() });
  const logins = await query<UserDoc>(C.users, { where: [['client_group_id', '==', c.group_id]] });
  for (const u of logins.filter((x) => x.status === 'disabled' && x.awaiting_approval)) {
    await setUserStatus(u.id, 'active');
    await db.collection(C.users).doc(u.id).update({ awaiting_approval: null });
  }
}
