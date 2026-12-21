import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Briefcase, ClipboardCheck, FolderPlus, IdCard, ListChecks, Pencil, Plus, Search, ShieldCheck, Trash2, UserCheck, Users, X, type LucideIcon } from 'lucide-react';
import { api, fmtDateTime } from '../api';
import { useUser, type Rights } from '../auth';
import { groupIfOther } from './Clients';
import {
  Alert, Badge, Button, Card, EmptyState, ErrorText, Field, Input, LoadingRows, PageHeader, Select, Table, Td, useConfirm, useLoad, useToast,
} from '../components/ui';

interface Client { id: string; legal_name: string; group_name: string; work_types: string[] }
interface WorkType { id: string; name: string }
interface ClientSet { id: string; name: string; company_ids: string[]; member_ids: string[] }
interface Staff { id: string; name: string; role: string; status: string; client_ids?: string[]; designation_id?: string | null; all_clients?: boolean; super_admin?: boolean }
interface Designation { id: string; name: string }

type Section = 'work' | 'tasks' | 'groups' | 'staff' | 'titles' | 'rights' | 'approvals';
const SECTIONS: { group: string; items: { id: Section; label: string; hint: string; icon: LucideIcon }[] }[] = [
  { group: 'Work', items: [
    { id: 'work', label: 'Work types', hint: 'What we do for each client', icon: Briefcase },
    { id: 'tasks', label: 'Task names', hint: 'Offered when adding tasks', icon: ListChecks },
  ] },
  { group: 'Staff', items: [
    { id: 'staff', label: 'Client access', hint: 'Which clients each person sees', icon: UserCheck },
    { id: 'groups', label: 'Client sets', hint: 'Bundles of clients for staff', icon: FolderPlus },
    { id: 'titles', label: 'Designations', hint: 'Job titles', icon: IdCard },
  ] },
  { group: 'Permissions', items: [
    { id: 'rights', label: 'Roles & rights', hint: 'Roles and file rights', icon: ShieldCheck },
    { id: 'approvals', label: 'Approvals', hint: 'Changes waiting for a super admin', icon: ClipboardCheck },
  ] },
];

/**
 * The masters, one section at a time, picked from a side list (a row of buttons on a phone). Super admins change them
 * directly; directors and managers see them and their changes wait for a super admin's approval.
 */
export function ClientMaster() {
  const superAdmin = !!useUser().super_admin;
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'work') as Section;
  const [clients, e1, reloadClients] = useLoad(() => api<Client[]>('/companies'));
  const [types, e2, reloadTypes] = useLoad(() => api<WorkType[]>('/work-types'));
  const [sets, e3, reloadSets] = useLoad(() => api<ClientSet[]>('/client-sets'));
  const [staff, e4, reloadStaff] = useLoad(() => api<Staff[]>('/users'));
  const [titles, e5, reloadTitles] = useLoad(() => api<Designation[]>('/designations'));
  // Super admins always see every client; everyone else on the staff is limited here.
  const team = (staff ?? []).filter((s) => s.status === 'active' && s.role !== 'client' && !s.super_admin);
  const ready = clients && types && sets && staff && titles;
  const count: Partial<Record<Section, number>> = { work: types?.length, groups: sets?.length, titles: titles?.length };
  return (
    <>
      <PageHeader title="Masters" subtitle="The lists and permissions the rest of the portal uses." />
      {!superAdmin && <div className="mb-5"><Alert tone="info">Only a super admin changes the Masters. What you change here is sent to a super admin, and applies once they approve it. See Approvals. Client access and client sets are changed by a super admin only.</Alert></div>}
      <ErrorText error={e1 || e2 || e3 || e4 || e5} />
      <div className="grid lg:grid-cols-[15rem_1fr] gap-6 items-start">
        <nav aria-label="Masters" className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-5 lg:overflow-visible lg:sticky lg:top-4">
          {SECTIONS.map((g) => (
            <div key={g.group} className="contents lg:block">
              <div className="hidden lg:block px-3 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">{g.group}</div>
              {g.items.map((i) => {
                const on = i.id === tab;
                return (
                  <button key={i.id} type="button" aria-current={on ? 'page' : undefined} onClick={() => setParams({ tab: i.id }, { replace: true })}
                    className={`shrink-0 lg:w-full flex items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${on ? 'bg-white ring-1 ring-brand-200 shadow-card' : 'hover:bg-ink/[0.04]'}`}>
                    <span className={`grid place-items-center size-8 rounded-lg shrink-0 ${on ? 'bg-brand-50 text-brand-700' : 'bg-ink/[0.04] text-slate-500'}`}><i.icon className="size-4" aria-hidden /></span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 text-sm font-semibold text-ink whitespace-nowrap">{i.label}
                        {count[i.id] !== undefined && <span className="text-xs font-normal text-slate-400 tabular-nums">{count[i.id]}</span>}</span>
                      <span className="hidden lg:block text-xs text-slate-500 truncate">{i.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="min-w-0">
          {!ready ? <LoadingRows rows={6} />
            : tab === 'work' ? <WorkTypes clients={clients} types={types} onChange={() => { reloadClients(); reloadTypes(); }} />
              : tab === 'tasks' ? <TaskNames />
                : tab === 'groups' ? <Groups clients={clients} sets={sets} team={team} onChange={reloadSets} />
                  : tab === 'staff' ? <EmployeeAccess clients={clients} sets={sets} staff={team} onChange={reloadStaff} />
                    : tab === 'titles' ? <Designations titles={titles} staff={staff.filter((s) => s.status === 'active')} onChange={() => { reloadTitles(); reloadStaff(); }} />
                      : tab === 'approvals' ? <Approvals onChange={() => { reloadClients(); reloadTypes(); reloadSets(); reloadStaff(); reloadTitles(); }} />
                        : <RolesAndRights onChange={reloadStaff} />}
        </div>
      </div>
    </>
  );
}

/** A searchable list of ticks, for clients or staff. */
function PickList({ items, picked, onChange, label }: { items: { id: string; name: string; hint?: string }[]; picked: Set<string>; onChange: (p: Set<string>) => void; label: string }) {
  const [q, setQ] = useState('');
  const shown = items.filter((i) => `${i.name} ${i.hint ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string, on: boolean) => { const n = new Set(picked); if (on) n.add(id); else n.delete(id); onChange(n); };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-2">
        <div className="relative flex-1 min-w-48">
          <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label}`} aria-label={`Search ${label}`} className="pl-9 h-9!" />
        </div>
        <span className="text-xs text-slate-500">{picked.size} chosen</span>
        <Button size="sm" variant="ghost" onClick={() => onChange(new Set([...picked, ...shown.map((i) => i.id)]))}>Tick all shown</Button>
        <Button size="sm" variant="ghost" onClick={() => onChange(new Set([...picked].filter((id) => !shown.some((i) => i.id === id))))}>Clear shown</Button>
      </div>
      <ul className="max-h-80 overflow-y-auto rounded-xl ring-1 ring-ink/10 divide-y divide-line">
        {shown.map((i) => (
          <li key={i.id}>
            <label className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 cursor-pointer">
              <input type="checkbox" className="size-4 accent-brand-500" checked={picked.has(i.id)} onChange={(e) => toggle(i.id, e.target.checked)} />
              <span className="text-sm text-ink">{i.name}</span>
              {i.hint && <span className="text-xs text-slate-500">{i.hint}</span>}
            </label>
          </li>
        ))}
        {!shown.length && <li className="px-4 py-3 text-sm text-slate-500">Nothing matches.</li>}
      </ul>
    </div>
  );
}

function WorkTypes({ clients, types, onChange }: { clients: Client[]; types: WorkType[]; onChange: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>();
  // Ticks show at once and build on each other, and saves go one after another, so quick clicks never undo one another.
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const latest = useRef<Record<string, string[]>>({});
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setErr(undefined);
    try { await fn(); if (ok) toast(ok); onChange(); } catch (e) { setErr(e); latest.current = {}; setTicked({}); onChange(); }
  };
  const add = () => run(() => api('/work-types', { body: { name: name.trim() } }).then(() => setName('')), `${name.trim()} added`);
  const remove = async (t: WorkType) => {
    if (await confirm({ title: `Remove ${t.name}?`, body: 'It is taken off every client that has it. Clients and their documents are not affected.', confirmLabel: 'Remove', danger: true })) {
      run(() => api(`/work-types/${t.id}`, { method: 'DELETE' }), `${t.name} removed`);
    }
  };
  const current = (c: Client) => ticked[c.id] ?? c.work_types;
  const toggle = (c: Client, id: string) => {
    const now = latest.current[c.id] ?? c.work_types;
    const next = now.includes(id) ? now.filter((w) => w !== id) : [...now, id];
    latest.current = { ...latest.current, [c.id]: next };
    setTicked(latest.current);
    saving.current = saving.current.then(() => run(() => api(`/companies/${c.id}/work-types`, { method: 'PUT', body: { work_types: next } })));
  };
  const shown = clients.filter((c) => `${c.legal_name} ${c.group_name}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Card title="Work types" description="Tick what we do for each client. The Clients page can then be filtered by it." padded={false}
      actions={<SearchBox value={q} onChange={setQ} label="Search clients" />}>
      <div className="px-5 py-4 border-b border-line flex flex-wrap items-center gap-2">
        {types.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-ink/[0.05] pl-3 pr-1 h-7 text-xs font-medium text-ink">
            {t.name}
            <button type="button" aria-label={`Remove ${t.name}`} onClick={() => remove(t)} className="grid place-items-center size-5 rounded-full text-slate-400 hover:bg-white hover:text-red-600"><X className="size-3" aria-hidden /></button>
          </span>
        ))}
        <span className="inline-flex gap-1.5">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Add a kind of work" aria-label="New kind of work" className="h-8! w-44! text-xs!"
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim().length >= 2) add(); }} />
          <Button size="sm" variant="secondary" icon={Plus} disabled={name.trim().length < 2} onClick={add}>Add</Button>
        </span>
      </div>
      {err !== undefined && <div className="px-5 pt-3"><ErrorText error={err} /></div>}
      {!shown.length ? <EmptyState icon={Users} title={q ? 'Nothing matches' : 'No clients yet'} /> : (
        <Table head={['Client', ...types.map((t) => <span key={t.id} className="block text-center">{t.name}</span>)]}>
          {shown.map((c) => (
            <tr key={c.id} className="hover:bg-slate-50/70">
              <Td className="min-w-52"><div className="font-semibold text-ink">{c.legal_name}</div>{groupIfOther(c) && <div className="text-xs text-slate-500">{groupIfOther(c)}</div>}</Td>
              {types.map((t) => (
                <Td key={t.id} className="text-center">
                  <input type="checkbox" className="size-4 accent-brand-500" aria-label={`${t.name} for ${c.legal_name}`} checked={current(c).includes(t.id)} onChange={() => toggle(c, t.id)} />
                </Td>
              ))}
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

/** The search box used across the masters. */
function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative">
      <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="pl-9 w-56! h-9!" />
    </div>
  );
}

function Groups({ clients, sets, team, onChange }: { clients: Client[]; sets: ClientSet[]; team: Staff[]; onChange: () => void }) {
  const superAdmin = !!useUser().super_admin;
  const toast = useToast();
  const confirm = useConfirm();
  const [openId, setOpenId] = useState<string | null>(sets[0]?.id ?? null);
  const [name, setName] = useState('');
  const [err, setErr] = useState<unknown>();
  const create = async () => {
    setErr(undefined);
    try { const s = await api<ClientSet>('/client-sets', { body: { name: name.trim() } }); setName(''); toast(`Set ${s.name} created`); setOpenId(s.id); onChange(); } catch (e) { setErr(e); }
  };
  const open = sets.find((s) => s.id === openId);
  return (
    <div className="grid lg:grid-cols-[18rem_1fr] gap-6 items-start">
      <Card title="Client sets" description="A set of clients given to chosen staff." padded={false}>
        <ul className="divide-y divide-line">
          {sets.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => setOpenId(s.id)} className={`w-full text-left px-5 py-3 hover:bg-slate-50 ${s.id === openId ? 'bg-brand-50/60' : ''}`}>
                <div className="text-sm font-semibold text-ink">{s.name}</div>
                <div className="text-xs text-slate-500">{s.company_ids.length} client{s.company_ids.length === 1 ? '' : 's'} · {s.member_ids.length} staff</div>
              </button>
            </li>
          ))}
        </ul>
        {superAdmin && <div className="p-4 border-t border-line space-y-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Audit clients – North" aria-label="New set name" />
          <Button icon={FolderPlus} className="w-full" disabled={name.trim().length < 2} onClick={create}>New set</Button>
          <ErrorText error={err} />
        </div>}
      </Card>
      {open ? <GroupEditor key={open.id} set={open} readOnly={!superAdmin} clients={clients} team={team} onSaved={onChange}
        onDelete={async () => {
          if (await confirm({ title: `Delete ${open.name}?`, body: 'Its staff lose the access this set gave them. Clients and documents are not affected.', confirmLabel: 'Delete set', danger: true })) {
            await api(`/client-sets/${open.id}`, { method: 'DELETE' }).then(() => { toast('Set deleted'); setOpenId(null); onChange(); }, (e) => toast((e as Error).message, 'error'));
          }
        }} />
        : <Card><EmptyState icon={Users} title="No set chosen">Create a set, tick its clients, then tick the staff who should see them.</EmptyState></Card>}
    </div>
  );
}

function GroupEditor({ set, clients, team, onSaved, onDelete, readOnly }: { set: ClientSet; clients: Client[]; team: Staff[]; onSaved: () => void; onDelete: () => void; readOnly: boolean }) {
  const toast = useToast();
  const [name, setName] = useState(set.name);
  const [picked, setPicked] = useState(new Set(set.company_ids));
  const [members, setMembers] = useState(new Set(set.member_ids));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/client-sets/${set.id}`, { method: 'PUT', body: { name: name.trim(), company_ids: [...picked], member_ids: [...members] } });
      toast(`${name.trim()} saved`); onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Card title={set.name} description="Ticked staff see every ticked client, with their usual file rights."
      actions={!readOnly && <Button variant="ghost" icon={Trash2} onClick={onDelete}>Delete set</Button>}>
      <div className="space-y-6">
        <Field label="Set name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <div><h3 className="text-sm font-semibold text-ink mb-2">Clients in this set</h3>
          <PickList label="clients" items={clients.map((c) => ({ id: c.id, name: c.legal_name, hint: groupIfOther(c) }))} picked={picked} onChange={setPicked} /></div>
        <div><h3 className="text-sm font-semibold text-ink mb-2">Staff who get these clients</h3>
          <PickList label="staff" items={team.map((s) => ({ id: s.id, name: s.name, hint: s.role }))} picked={members} onChange={setMembers} /></div>
        <ErrorText error={err} />
        {readOnly ? <p className="text-sm text-slate-500">Only a super admin changes client sets.</p>
          : <div className="flex justify-end"><Button busy={busy} onClick={save} disabled={name.trim().length < 2}>Save set</Button></div>}
      </div>
    </Card>
  );
}

function EmployeeAccess({ clients, sets, staff, onChange }: { clients: Client[]; sets: ClientSet[]; staff: Staff[]; onChange: () => void }) {
  const me = useUser();
  const [who, setWho] = useState(staff.find((s) => s.id !== me.id)?.id ?? '');
  const [q, setQ] = useState('');
  const person = staff.find((s) => s.id === who);
  const sees = (s: Staff) => (s.role !== 'employee' && s.all_clients !== false ? 'Every client' : `${s.client_ids?.length ?? 0} ticked`);
  const shown = staff.filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  if (!staff.length) return <Card><EmptyState icon={Users} title="No staff yet" /></Card>;
  return (
    <div className="grid lg:grid-cols-[18rem_1fr] gap-6 items-start">
      <Card title="People" padded={false}>
        <div className="px-4 pb-3"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" aria-label="Search staff" className="h-9!" /></div>
        <ul className="divide-y divide-line max-h-[32rem] overflow-y-auto">
          {shown.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => setWho(s.id)} aria-current={s.id === who ? 'true' : undefined}
                className={`w-full text-left px-5 py-2.5 hover:bg-slate-50 ${s.id === who ? 'bg-brand-50/60' : ''}`}>
                <div className="text-sm font-semibold text-ink">{s.name}{s.id === me.id && <span className="text-xs font-normal text-slate-400"> (you)</span>}</div>
                <div className="text-xs text-slate-500">{title(s.role)} · {sees(s)}</div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {person ? (
        <Card title={person.name} description="They also see clients from their sets, clients they manage or added, and clients of their open tasks.">
          {!me.super_admin
            ? <p className="text-sm text-slate-500">{person.name} {sees(person) === 'Every client' ? 'sees every client' : `has ${sees(person)} client${person.client_ids?.length === 1 ? '' : 's'}`}. Only a super admin changes client access.</p>
            : <div className="space-y-4"><EmployeeTicks key={person.id} person={person} clients={clients} sets={sets} onSaved={onChange} /></div>}
        </Card>
      ) : <Card><EmptyState icon={Users} title="Pick a person">Choose someone on the left to tick the clients they see.</EmptyState></Card>}
    </div>
  );
}

function EmployeeTicks({ person, clients, sets, onSaved }: { person: Staff; clients: Client[]; sets: ClientSet[]; onSaved: () => void }) {
  const toast = useToast();
  const [picked, setPicked] = useState(new Set(person.client_ids ?? []));
  const manager = person.role === 'manager' || person.role === 'director'; // may see every client; employees never do
  const [everyClient, setEveryClient] = useState(manager && person.all_clients !== false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const viaGroups = sets.filter((s) => s.member_ids.includes(person.id));
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/users/${person.id}/clients`, { method: 'PUT', body: { company_ids: [...picked], ...(manager && { all_clients: everyClient }) } });
      toast(`${person.name}'s clients saved`); onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <>
      {!!viaGroups.length && (
        <p className="text-sm text-slate-600">Also through sets: {viaGroups.map((s) => <Badge key={s.id} tone="brand">{s.name}</Badge>)}</p>
      )}
      {manager && (
        <label className="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-500" checked={everyClient} onChange={(e) => setEveryClient(e.target.checked)} />
          <span className="text-sm text-ink">Sees every client
            <span className="block text-xs text-slate-500">{person.role === 'director' ? 'A director sees only the clients given here unless this is ticked. ' : ''}Untick to limit {person.name} to the clients ticked below, plus their groups, clients they manage or added, and clients of their open tasks.</span></span>
        </label>
      )}
      {everyClient ? <p className="text-sm text-slate-500">{person.name} sees every client.</p>
        : <PickList label="clients" items={clients.map((c) => ({ id: c.id, name: c.legal_name, hint: groupIfOther(c) }))} picked={picked} onChange={setPicked} />}
      <ErrorText error={err} />
      <div className="flex justify-end"><Button busy={busy} onClick={save}>Save for {person.name}</Button></div>
    </>
  );
}

function Designations({ titles, staff, onChange }: { titles: Designation[]; staff: Staff[]; onChange: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [err, setErr] = useState<unknown>();
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setErr(undefined);
    try { await fn(); toast(ok); onChange(); } catch (e) { setErr(e); onChange(); }
  };
  const holders = (id: string) => staff.filter((s) => s.designation_id === id).length;
  const add = () => run(() => api('/designations', { body: { name: name.trim() } }).then(() => setName('')), `${name.trim()} added`);
  const rename = () => editing && run(() => api(`/designations/${editing.id}`, { method: 'PUT', body: { name: editing.name.trim() } }).then(() => setEditing(null)), 'Designation renamed');
  const remove = async (d: Designation) => {
    const n = holders(d.id);
    if (await confirm({ title: `Remove ${d.name}?`, body: n ? `${n} staff member${n === 1 ? '' : 's'} will have no designation until you give them another.` : 'Nobody has this designation.', confirmLabel: 'Remove', danger: true })) {
      run(() => api(`/designations/${d.id}`, { method: 'DELETE' }), `${d.name} removed`);
    }
  };
  const assign = (s: Staff, id: string) => run(() => api(`/users/${s.id}/designation`, { method: 'PUT', body: { designation_id: id || null } }), `${s.name}'s designation saved`);
  return (
    <div className="grid lg:grid-cols-[22rem_1fr] gap-6 items-start">
      <Card title="Designations" description="Titles for your staff. A designation is a label: what someone can do still comes from their role." padded={false}>
        <ul className="divide-y divide-line">
          {titles.map((d) => (
            <li key={d.id} className="flex items-center gap-2 px-5 py-2.5">
              {editing?.id === d.id ? (
                <>
                  <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={60} aria-label={`New name for ${d.name}`} autoFocus
                    onKeyDown={(e) => { if (e.key === 'Enter' && editing.name.trim().length >= 2) rename(); if (e.key === 'Escape') setEditing(null); }} className="h-9!" />
                  <Button size="sm" disabled={editing.name.trim().length < 2} onClick={rename}>Save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-sm font-semibold text-ink">{d.name}</span>
                  <span className="text-xs text-slate-500">{holders(d.id)} staff</span>
                  <button type="button" aria-label={`Rename ${d.name}`} onClick={() => setEditing({ id: d.id, name: d.name })} className="grid place-items-center size-8 rounded-full text-slate-400 hover:bg-slate-100 hover:text-ink"><Pencil className="size-4" aria-hidden /></button>
                  <button type="button" aria-label={`Remove ${d.name}`} onClick={() => remove(d)} className="grid place-items-center size-8 rounded-full text-slate-400 hover:bg-slate-100 hover:text-red-600"><Trash2 className="size-4" aria-hidden /></button>
                </>
              )}
            </li>
          ))}
          {!titles.length && <li className="px-5 py-3 text-sm text-slate-500">No designations yet. Add the first one below.</li>}
        </ul>
        <div className="p-4 border-t border-line flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Senior Accountant" aria-label="New designation" onKeyDown={(e) => { if (e.key === 'Enter' && name.trim().length >= 2) add(); }} />
          <Button icon={Plus} disabled={name.trim().length < 2} onClick={add}>Add</Button>
        </div>
        <div className="px-4 pb-2"><ErrorText error={err} /></div>
      </Card>
      <Card title="Staff" description="Pick a designation for each person. Change it here any time." padded={false}>
        <Table head={['Name', 'Role', 'Designation']}>
          {staff.map((s) => (
            <tr key={s.id}>
              <Td className="font-semibold text-ink">{s.name}</Td>
              <Td className="text-slate-600">{s.role[0].toUpperCase() + s.role.slice(1)}</Td>
              <Td>
                <Select value={s.designation_id ?? ''} onChange={(e) => assign(s, e.target.value)} aria-label={`Designation for ${s.name}`} className="max-w-60">
                  <option value="">No designation</option>
                  {titles.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

interface Person { id: string; name: string; role: string; status: string; email: string | null; username: string | null; group_name: string | null; rights: Rights; custom: boolean; super_admin?: boolean }
const RIGHT_LABEL: Record<keyof Rights, string> = {
  view: 'View', edit: 'Review', move: 'Move files', moveFolder: 'Move folders', renameFile: 'Rename files', renameFolder: 'Rename folders',
  download: 'Download', downloadFolder: 'Download folders', delete: 'Delete files', deleteFolder: 'Delete folders',
};
const RIGHT_MEANS: Record<keyof Rights, string> = {
  view: 'Open files in the portal.', edit: 'Accept a file, or ask the client to upload it again.', move: 'Move files to another year or folder.',
  moveFolder: 'Move a folder with everything in it.', renameFile: 'Change a file\u2019s name.', renameFolder: 'Change a folder\u2019s name.',
  download: 'Save a copy of a file.', downloadFolder: 'Save a whole folder as one .zip.', delete: 'Remove a file.', deleteFolder: 'Remove a folder with every file in it.',
};
const STAFF_RIGHTS = ['view', 'edit', 'move', 'moveFolder', 'renameFile', 'renameFolder', 'download', 'downloadFolder', 'delete', 'deleteFolder'] as const;
const CLIENT_RIGHTS = ['view', 'download', 'downloadFolder', 'delete'] as const;
const title = (role: string) => (role === 'super_admin' ? 'Super admin' : role[0].toUpperCase() + role.slice(1));

/** The director changes staff roles and ticks what each person, staff or client, may do with files. */
function RolesAndRights({ onChange }: { onChange: () => void }) {
  const me = useUser();
  const toast = useToast();
  const confirm = useConfirm();
  const [people, loadErr, reload] = useLoad(() => api<Person[]>('/rights'));
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'staff' | 'client'>('staff');
  const [err, setErr] = useState<unknown>();
  // Ticks show at once and saves go one after another, so quick clicks never undo one another.
  const [ticked, setTicked] = useState<Record<string, Rights>>({});
  const latest = useRef<Record<string, Rights>>({});
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const forget = (id?: string) => {
    latest.current = id ? Object.fromEntries(Object.entries(latest.current).filter(([k]) => k !== id)) : {};
    setTicked(latest.current);
  };
  const save = (fn: () => Promise<unknown>, ok?: string) => {
    saving.current = saving.current.then(async () => {
      setErr(undefined);
      try { await fn(); if (ok) toast(ok); } catch (e) { setErr(e); forget(); }
      reload();
    });
  };
  const rightsNow = (p: Person) => ticked[p.id] ?? p.rights;
  const toggle = (p: Person, r: keyof Rights) => {
    const next = { ...(latest.current[p.id] ?? p.rights), [r]: !(latest.current[p.id] ?? p.rights)[r] };
    latest.current = { ...latest.current, [p.id]: next };
    setTicked(latest.current);
    save(() => api(`/users/${p.id}/rights`, { method: 'PUT', body: { rights: next } }));
  };
  const reset = (p: Person) => { forget(p.id); save(() => api(`/users/${p.id}/rights`, { method: 'PUT', body: { rights: null } }), `${p.name} is back to the ${p.role} default`); };
  const setRole = async (p: Person, role: string) => {
    const name = title(role).toLowerCase();
    if (await confirm({ title: `Make ${p.name} a ${name}?`, body: `Their file rights go back to the ${role === 'super_admin' ? 'director' : name} default. ${role === 'super_admin' ? 'A super admin can do everything a director can, keeps the Masters, approves others\u2019 changes, and can edit or complete any task.' : role === 'director' ? 'A director can do everything, including deleting files and changing other people\u2019s roles.' : ''}`, confirmLabel: `Make ${name}` })) {
      forget(p.id);
      save(async () => { await api(`/users/${p.id}/role`, { method: 'PUT', body: { role } }); onChange(); }, `${p.name} is now a ${name}`);
    }
  };
  if (!people) return loadErr ? <ErrorText error={loadErr} /> : <LoadingRows rows={6} />;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (p: Person) => words.every((w) => `${p.name} ${p.group_name ?? ''} ${p.email ?? ''} ${p.username ?? ''} ${p.role}`.toLowerCase().includes(w));
  const active = people.filter((p) => p.status === 'active' && found(p));
  const staff = active.filter((p) => p.role !== 'client');
  const clients = active.filter((p) => p.role === 'client');
  const box = (p: Person, r: keyof Rights, locked = false) => (
    <Td key={r} className="text-center">
      <input type="checkbox" className="size-4 accent-brand-500 disabled:opacity-40" aria-label={`${RIGHT_LABEL[r]} for ${p.name}`}
        checked={rightsNow(p)[r]} disabled={locked} onChange={() => toggle(p, r)} />
    </Td>
  );
  const resetCell = (p: Person) => (
    <Td className="text-right whitespace-nowrap">{p.custom && <Button size="sm" variant="ghost" onClick={() => reset(p)}>Back to default</Button>}</Td>
  );
  const superAdmin = !!me.super_admin;
  const canSetRole = superAdmin || me.role === 'director';
  const segment = (v: typeof show, label: string, n: number) => (
    <button type="button" aria-pressed={show === v} onClick={() => setShow(v)}
      className={`h-8 px-3.5 rounded-full text-sm font-medium ${show === v ? 'bg-white text-ink shadow-card ring-1 ring-ink/[0.06]' : 'text-slate-600 hover:text-ink'}`}>
      {label} <span className="text-xs text-slate-400 tabular-nums">{n}</span>
    </button>
  );
  return (
    <Card title="Roles & rights" padded={false}
      description={show === 'staff' ? 'Everyone can upload and make folders. Directors always have every right.' : 'What each client login may do with its own company\u2019s files. Clients never move or rename.'}
      actions={<SearchBox value={q} onChange={setQ} label="Search name, client or email" />}>
      <div className="px-5 pb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex gap-1 rounded-full bg-ink/[0.05] p-1">{segment('staff', 'Staff', staff.length)}{segment('client', 'Client logins', clients.length)}</div>
        <details className="text-sm text-slate-600">
          <summary className="cursor-pointer select-none font-medium text-brand-700">What each right means</summary>
          <dl className="mt-2 grid sm:grid-cols-2 gap-x-6 gap-y-1 text-xs max-w-2xl">
            {(show === 'staff' ? STAFF_RIGHTS : CLIENT_RIGHTS).map((r) => (
              <div key={r} className="flex gap-2"><dt className="font-semibold text-ink shrink-0">{r === 'delete' && show === 'client' ? 'Delete own uploads' : RIGHT_LABEL[r]}</dt>
                <dd>{r === 'delete' && show === 'client' ? 'Remove files they uploaded, within 24 hours.' : RIGHT_MEANS[r]}</dd></div>
            ))}
            {show === 'staff' && <div className="flex gap-2"><dt className="font-semibold text-ink shrink-0">Super admin</dt><dd>A director who also keeps the Masters, approves others&rsquo; changes, and can edit or complete any task. Only a super admin gives this role.</dd></div>}
          </dl>
        </details>
      </div>
      {err !== undefined && <div className="px-5 pb-3"><ErrorText error={err} /></div>}
      {show === 'staff' ? (!staff.length ? <EmptyState icon={Users} title="Nothing matches" /> : (
        <Table head={['Name', 'Role', ...STAFF_RIGHTS.map((r) => <span key={r} title={RIGHT_MEANS[r]} className="block text-center">{RIGHT_LABEL[r]}</span>), '']}>
          {staff.map((p) => {
            const self = p.id === me.id;
            return (
              <tr key={p.id} className="hover:bg-slate-50/70">
                <Td><div className="font-semibold text-ink whitespace-nowrap">{p.name}{self && <span className="text-xs font-normal text-slate-400"> (you)</span>}</div><div className="text-xs text-slate-500">{p.username ?? p.email}</div></Td>
                <Td>
                  {canSetRole && !self && (superAdmin || !p.super_admin) ? (
                    <Select value={p.super_admin ? 'super_admin' : p.role} onChange={(e) => setRole(p, e.target.value)} aria-label={`Role for ${p.name}`} className="w-36! min-w-36">
                      {[...(superAdmin ? ['super_admin'] : []), 'director', 'manager', 'employee'].map((r) => <option key={r} value={r}>{title(r)}</option>)}
                    </Select>
                  ) : <Badge tone={p.super_admin ? 'blue' : p.role === 'director' ? 'ink' : p.role === 'manager' ? 'brand' : 'slate'}>{title(p.super_admin ? 'super_admin' : p.role)}</Badge>}
                </Td>
                {STAFF_RIGHTS.map((r) => box(p, r, p.role === 'director' || (self && !superAdmin)))}
                {resetCell(p)}
              </tr>
            );
          })}
        </Table>
      )) : (!clients.length ? <EmptyState icon={Users} title={q ? 'Nothing matches' : 'No client logins yet'} /> : (
        <Table head={['Name', 'Client', ...CLIENT_RIGHTS.map((r) => <span key={r} className="block text-center">{r === 'delete' ? 'Delete own uploads' : RIGHT_LABEL[r]}</span>), '']}>
          {clients.map((p) => (
            <tr key={p.id} className="hover:bg-slate-50/70">
              <Td><div className="font-semibold text-ink">{p.name}</div><div className="text-xs text-slate-500">{p.username ?? p.email}</div></Td>
              <Td className="text-slate-600">{p.group_name}</Td>
              {CLIENT_RIGHTS.map((r) => box(p, r))}
              {resetCell(p)}
            </tr>
          ))}
        </Table>
      ))}
    </Card>
  );
}

interface ChangeRequest {
  id: string; label: string; requested_by_name: string; created_at: string; status: 'pending' | 'approving' | 'approved' | 'rejected';
  decided_by_name?: string | null; decided_at?: string | null; note?: string | null;
}
const STATUS: Record<ChangeRequest['status'], [string, 'amber' | 'green' | 'red']> = {
  pending: ['Waiting', 'amber'], approving: ['Applying', 'amber'], approved: ['Approved', 'green'], rejected: ['Turned down', 'red'],
};

/** Changes to the Masters and client groups that wait for a super admin. Super admins approve or turn them down; others see their own. */
function Approvals({ onChange }: { onChange: () => void }) {
  const superAdmin = !!useUser().super_admin;
  const [rows, err, reload] = useLoad(() => api<ChangeRequest[]>('/change-requests'));
  const toast = useToast();
  const confirm = useConfirm();
  const [fail, setFail] = useState<unknown>();
  const decide = async (r: ChangeRequest, decision: 'approve' | 'reject') => {
    let note: string | undefined;
    if (decision === 'reject') {
      const c = await confirm({ title: 'Turn down this change?', body: r.label, confirmLabel: 'Turn down', danger: true, input: { label: 'Reason (optional)' } });
      if (!c) return;
      note = c.value || undefined;
    }
    setFail(undefined);
    try {
      await api(`/change-requests/${r.id}/decision`, { body: { decision, note } });
      toast(decision === 'approve' ? 'Approved: the change is made' : 'Turned down');
      onChange();
    } catch (e) { setFail(e); }
    reload();
  };
  return (
    <Card title="Approvals" padded={false}
      description={superAdmin ? 'Changes directors and managers asked for. Approving makes the change as if they had made it.' : 'Changes you asked for, and what a super admin decided.'}>
      <div className="px-5"><ErrorText error={err || fail} /></div>
      {!rows ? <LoadingRows rows={4} /> : !rows.length ? <EmptyState icon={ClipboardCheck} title="Nothing waiting" /> : (
        <Table head={['Change', 'Asked by', 'Status', '']}>
          {rows.map((r) => (
            <tr key={r.id} className="hover:bg-slate-50/70 align-top">
              <Td><div className="text-sm text-ink">{r.label}</div>{r.note && <div className="text-xs text-slate-500 mt-0.5">Reason: {r.note}</div>}</Td>
              <Td className="whitespace-nowrap"><div className="text-sm">{r.requested_by_name}</div><div className="text-xs text-slate-500">{fmtDateTime(r.created_at)}</div></Td>
              <Td className="whitespace-nowrap"><Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
                {r.decided_by_name && r.status !== 'pending' && <div className="text-xs text-slate-500 mt-1">{r.decided_by_name}, {fmtDateTime(r.decided_at)}</div>}</Td>
              <Td className="text-right whitespace-nowrap">
                {superAdmin && r.status === 'pending' && <div className="flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={() => decide(r, 'reject')}>Turn down</Button>
                  <Button size="sm" onClick={() => decide(r, 'approve')}>Approve</Button>
                </div>}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

interface TaskName { id: string; name: string }

/** The list of task names used by scheduled tasks and employees' own tasks. Directors and managers keep it. */
function TaskNames() {
  const [names, err, reload] = useLoad(() => api<TaskName[]>('/task-names'));
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [fail, setFail] = useState<unknown>();
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setFail(undefined);
    try { await fn(); toast(ok); } catch (e) { setFail(e); }
    reload();
  };
  const add = () => run(() => api('/task-names', { body: { name: name.trim() } }).then(() => setName('')), `${name.trim()} added`);
  const remove = async (t: TaskName) => {
    if (await confirm({ title: `Remove ${t.name}?`, body: 'It will no longer be offered. Schedules and tasks already using it keep their name.', confirmLabel: 'Remove', danger: true })) {
      run(() => api(`/task-names/${t.id}`, { method: 'DELETE' }), `${t.name} removed`);
    }
  };
  return (
    <Card title="Task names" description="Offered in a list when scheduling a task and when an employee adds their own task." padded={false} className="max-w-xl">
      <ErrorText error={err || fail} />
      <ul className="divide-y divide-line">
        {names?.map((t) => (
          <li key={t.id} className="flex items-center gap-2 px-5 py-2.5">
            <span className="flex-1 text-sm font-semibold text-ink">{t.name}</span>
            <button type="button" aria-label={`Remove ${t.name}`} onClick={() => remove(t)} className="grid place-items-center size-8 rounded-full text-slate-400 hover:bg-slate-100 hover:text-red-600"><Trash2 className="size-4" aria-hidden /></button>
          </li>
        ))}
        {names && !names.length && <li className="px-5 py-3 text-sm text-slate-500">No task names yet. Add the first one below, for example GSTR-1 filing.</li>}
      </ul>
      <div className="p-4 border-t border-line flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. GSTR-3B filing" aria-label="New task name"
          onKeyDown={(e) => { if (e.key === 'Enter' && name.trim().length >= 2) add(); }} />
        <Button icon={Plus} disabled={name.trim().length < 2} onClick={add}>Add</Button>
      </div>
    </Card>
  );
}
