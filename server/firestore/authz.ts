import { HttpError, type SessionUser } from './http.ts';
import { getById, query } from './store.ts';
import { takenCompanyIds } from './schedules.ts';
import { OPEN_STATUSES, getTask } from './tasks.ts';
import { C, type ClientSetDoc, type CompanyDoc, type TaskDoc, type UserDoc } from './types.ts';

/**
 * Every data route goes through these checks (same rules as server/authz.ts). The UI hides what a user
 * cannot do, but the server is the only place access is decided.
 */

// req.user is a fresh object per request, so this caches the scope for exactly one request.
const scopes = new WeakMap<SessionUser, Promise<string[] | null>>();

/** Company ids the user may see at all. `null` means every company (Director). */
/**
 * Whether someone sees every client without ticks: super admins always; managers unless a super admin limited them;
 * directors only when a super admin gave them every client. Employees never.
 */
export const seesEveryClient = (u: Pick<UserDoc, 'role' | 'all_clients' | 'super_admin'>) =>
  !!u.super_admin || (u.role === 'manager' ? u.all_clients !== false : u.role === 'director' ? u.all_clients === true : false);

export function companyScope(u: SessionUser): Promise<string[] | null> {
  let p = scopes.get(u);
  if (!p) { p = computeScope(u); scopes.set(u, p); }
  return p;
}

async function computeScope(u: SessionUser): Promise<string[] | null> {
  if (u.super_admin) return null; // super admins can step into any task
  switch (u.role) {
    case 'director':
    case 'manager': {
      // Every client if a super admin allows it (see seesEveryClient). Otherwise: ticked clients, sets, clients they
      // manage or added, clients of their open tasks (as reviewer, creator or assignee) and of scheduled tasks they took.
      const me = await getById<UserDoc>(C.users, u.id);
      if (!me || seesEveryClient(me)) return me ? null : [];
      const [taken, managed, added, sets, ...taskLists] = await Promise.all([
        takenCompanyIds(u.id),
        query<CompanyDoc>(C.companies, { where: [['manager_id', '==', u.id]] }),
        query<CompanyDoc>(C.companies, { where: [['created_by', '==', u.id]] }),
        query<ClientSetDoc>(C.clientSets, { where: [['member_ids', 'array-contains', u.id]] }),
        ...(['reviewer_id', 'created_by', 'assignee_id'] as const).map((f) => query<TaskDoc>(C.tasks, { where: [[f, '==', u.id]] })),
      ]);
      return [...new Set([
        ...(me.client_ids ?? []), ...taken, ...managed.map((c) => c.id), ...added.map((c) => c.id), ...sets.flatMap((s) => s.company_ids),
        ...taskLists.flat().filter((t) => OPEN_STATUSES.includes(t.status)).map((t) => t.company_id),
      ])];
    }
    case 'employee': {
      // Open tasks, scheduled tasks they took, and clients they added, plus what the director gave them in the client master.
      const [tasks, taken, added, me, sets] = await Promise.all([
        query<TaskDoc>(C.tasks, { where: [['assignee_id', '==', u.id]] }),
        takenCompanyIds(u.id),
        query<CompanyDoc>(C.companies, { where: [['created_by', '==', u.id]] }),
        getById<UserDoc>(C.users, u.id),
        query<ClientSetDoc>(C.clientSets, { where: [['member_ids', 'array-contains', u.id]] }),
      ]);
      return [...new Set([
        ...tasks.filter((t) => OPEN_STATUSES.includes(t.status)).map((t) => t.company_id), ...taken, ...added.map((c) => c.id),
        ...(me?.client_ids ?? []), ...sets.flatMap((s) => s.company_ids),
      ])];
    }
    case 'client': {
      // Their own client group and any others they were given.
      const groups = u.client_group_ids ?? (u.client_group_id ? [u.client_group_id] : []);
      const lists = await Promise.all(groups.map((g) => query<CompanyDoc>(C.companies, { where: [['group_id', '==', g]] })));
      return lists.flat().map((c) => c.id);
    }
  }
}

export async function inScope(u: SessionUser, companyId: string): Promise<boolean> {
  const scope = await companyScope(u);
  return scope === null || scope.includes(companyId);
}

/** The company, if the user may see it. 404 rather than 403, so users cannot probe which company ids exist. */
export async function assertCompany(u: SessionUser, companyId: string): Promise<CompanyDoc> {
  const c = (await inScope(u, companyId)) ? await getById<CompanyDoc>(C.companies, companyId) : undefined;
  if (!c) throw new HttpError(404, 'Not found.');
  // Until approved, only the people who decide (its manager, directors) work on it.
  if (c.approval === 'pending' && (u.role === 'employee' || u.role === 'client')) throw new HttpError(403, 'This client is waiting for approval by its manager or a director.', 'pending');
  return c;
}

/**
 * The approved companies of a client group that this person may work on, for work set up for the whole group.
 * 404 when there are none, so a group outside their clients looks the same as one that does not exist.
 */
export async function groupCompanies(u: SessionUser, groupId: string): Promise<CompanyDoc[]> {
  const scope = await companyScope(u);
  const list = (await query<CompanyDoc>(C.companies, { where: [['group_id', '==', groupId]] }))
    .filter((c) => c.approval !== 'pending' && (!scope || scope.includes(c.id)))
    .sort((a, b) => a.legal_name.localeCompare(b.legal_name));
  if (!list.length) throw new HttpError(404, 'No clients of yours are in this group.');
  return list;
}

/** Anyone who may see the company sees all its files: for an employee, a client they added or have an open task for. */
export async function canViewDocument(u: SessionUser, doc: { company_id: string }): Promise<boolean> {
  return inScope(u, doc.company_id);
}

export async function loadTask(u: SessionUser, taskId: string): Promise<TaskDoc> {
  const t = await getTask(taskId);
  if (!t) throw new HttpError(404, 'Not found.');
  const visible =
    ((u.role === 'director' || u.role === 'manager') && (await inScope(u, t.company_id))) ||
    (u.role === 'employee' && t.assignee_id === u.id) ||
    (u.role === 'client' && (await inScope(u, t.company_id)));
  if (!visible) throw new HttpError(404, 'Not found.');
  return t;
}

/** Who may assign, grant access, and approve: a Director, or the manager who reviews or created the task. */
export function isTaskOwner(u: SessionUser, t: TaskDoc): boolean {
  return u.role === 'director' || !!u.super_admin || (u.role === 'manager' && (t.reviewer_id === u.id || t.created_by === u.id));
}

// shortcut: loads every user/company to resolve names (no joins in Firestore); fine for one firm, page or cache past a few thousand.
export async function userNames(): Promise<Map<string, UserDoc>> {
  return new Map((await query<UserDoc>(C.users)).map((u) => [u.id, u]));
}
export async function companyMap(): Promise<Map<string, CompanyDoc>> {
  return new Map((await query<CompanyDoc>(C.companies)).map((c) => [c.id, c]));
}
