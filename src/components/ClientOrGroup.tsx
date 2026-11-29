import { Field, Select } from './ui';

export interface Group { id: string; name: string; count: number }
type Company = { id: string; legal_name: string; group_id: string; group_name: string };

/** Client groups with two or more clients, from the clients list (a group of one is just that client). */
export function groupsOf(companies: Company[]): Group[] {
  const by = new Map<string, Group>();
  for (const c of companies) {
    const g = by.get(c.group_id) ?? { id: c.group_id, name: c.group_name || c.legal_name, count: 0 };
    g.count++;
    by.set(c.group_id, g);
  }
  return [...by.values()].filter((g) => g.count > 1).sort((a, b) => a.name.localeCompare(b.name));
}

/** Picks one client, or a whole client group (one piece of work is made for each of its clients). */
export function ClientOrGroup({ value, groups, companies, onChange, groupHint }: {
  value: { for: string; company_id: string; group_id: string }; groups: Group[]; companies: Company[];
  onChange: (v: { for: string; company_id: string; group_id: string }) => void; groupHint: string;
}) {
  const group = value.for === 'group';
  return (
    <>
      <Field label="For">
        <Select value={value.for} onChange={(e) => onChange({ for: e.target.value, company_id: '', group_id: '' })}>
          <option value="client">One client</option>
          <option value="group">A whole client group</option>
        </Select>
      </Field>
      {group ? (
        <Field label="Client group" hint={groups.length ? groupHint : 'No client group has two or more firms yet. Open a client and use “Change group” to put an owner’s firms in one group.'}>
          <Select value={value.group_id} onChange={(e) => onChange({ ...value, group_id: e.target.value })}>
            <option value="">Choose a group</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.count} clients</option>)}
          </Select>
        </Field>
      ) : (
        <Field label="Client">
          <Select value={value.company_id} onChange={(e) => onChange({ ...value, company_id: e.target.value })}>
            <option value="">Choose a client</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.legal_name}</option>)}
          </Select>
        </Field>
      )}
    </>
  );
}
