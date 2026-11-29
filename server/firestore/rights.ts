import type { Role } from './types.ts';

/** What a person may do with files. The director sets these per person in Masters; otherwise the role decides. */
export const RIGHTS = ['view', 'edit', 'move', 'moveFolder', 'renameFile', 'renameFolder', 'download', 'downloadFolder', 'delete', 'deleteFolder'] as const;
export type Right = (typeof RIGHTS)[number];
export type Rights = Record<Right, boolean>;

/**
 * Today's behaviour, so nothing changes until a director changes it. Client "delete" = their own uploads within 24 hours.
 * "edit" = accept a file or ask for a re-upload; "move" = move files to another year, folder or month.
 * "deleteFolder" removes a whole folder (year, type, month or a made folder) with every file in it, so it is separate.
 * "downloadFolder" saves a whole folder as one .zip. "moveFolder" moves a folder with everything in it; "renameFile" and
 * "renameFolder" change names. Not set for someone = the same as their "move", so nobody gains a right by this change.
 */
export const ROLE_RIGHTS: Record<Role, Rights> = {
  director: { view: true, edit: true, move: true, moveFolder: true, renameFile: true, renameFolder: true, download: true, downloadFolder: true, delete: true, deleteFolder: true },
  manager: { view: true, edit: true, move: true, moveFolder: true, renameFile: true, renameFolder: true, download: true, downloadFolder: true, delete: false, deleteFolder: false },
  employee: { view: true, edit: false, move: false, moveFolder: false, renameFile: false, renameFolder: false, download: true, downloadFolder: false, delete: false, deleteFolder: false },
  client: { view: true, edit: false, move: false, moveFolder: false, renameFile: false, renameFolder: false, download: true, downloadFolder: false, delete: true, deleteFolder: false },
};

/** Rights a client login never has, whatever is stored. */
export const CLIENT_NEVER = { edit: false, move: false, moveFolder: false, renameFile: false, renameFolder: false, deleteFolder: false } as const;

/** Directors always have every right (so the firm can never lock itself out); clients never edit, move, rename or delete folders. */
export function rightsOf(u: { role: Role; rights?: Partial<Rights> | null }): Rights {
  if (u.role === 'director') return ROLE_RIGHTS.director;
  const set = u.rights ?? {};
  // Rights set before "move" was its own right: moving came with edit.
  const move = set.move ?? set.edit ?? ROLE_RIGHTS[u.role].move;
  const r = { ...ROLE_RIGHTS[u.role], moveFolder: move, renameFile: move, renameFolder: move, ...set, move };
  return u.role === 'client' ? { ...r, ...CLIENT_NEVER } : r;
}
