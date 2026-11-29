import { properName } from '../shared.ts';
import { db } from './client.ts';
import { C } from './types.ts';

/** Names shown across the portal, tidied by properName. Tally names and folder names are left exactly as they are. */
const NAMED: [string, string][] = [
  [C.companies, 'legal_name'], [C.clientGroups, 'name'], [C.users, 'name'], [C.designations, 'name'], [C.taskNames, 'name'], [C.workTypes, 'name'],
];

/** Tidies names saved before names were tidied on entry. Safe to run every start: only names that change are written. */
export async function tidyNames(): Promise<number> {
  let changed = 0;
  for (const [collection, field] of NAMED) {
    let batch = db.batch(), inBatch = 0;
    for (const d of (await db.collection(collection).get()).docs) {
      const v = d.get(field);
      if (typeof v !== 'string' || properName(v) === v) continue;
      batch.update(d.ref, { [field]: properName(v) });
      changed++;
      if (++inBatch === 400) { await batch.commit(); batch = db.batch(); inBatch = 0; }
    }
    if (inBatch) await batch.commit();
  }
  return changed;
}
