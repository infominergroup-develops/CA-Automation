import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FolderPlus, Pencil, Plus, Search, Trash2, Users, X } from 'lucide-react';
import { api } from '../api';
import { useUser, type Rights } from '../auth';
import { groupIfOther } from './Clients';
import {
  Badge, Button, Card, Chip, EmptyState, ErrorText, Field, Input, LoadingRows, PageHeader, Select, Table, Tabs, Td, useConfirm, useLoad, useToast,
} from '../components/ui';

interface Client { id: string; legal_name: string; group_name: string; work_types: string[] }
interface WorkType { id: string; name: string }
interface ClientSet { id: string; name: string; company_ids: string[]; member_ids: string[] }
interface Staff { id: string; name: string; role: string; status: string; client_ids?: string[]; designation_id?: string | null; all_clients?: boolean }
interface Designation { id: string; name: string }

/** Directors see every master; managers only the task names, which they keep too. */
export function ClientMaster() {
  return useUser().role === 'director' ? <DirectorMasters /> : (
    <>
      <PageHeader title="Masters" subtitle="Task names to pick from when scheduling work and when employees add their own tasks." />
      <TaskNames />
    </>
  );
}

/** Director's masters: what work we do for each client, which staff see which clients, staff designations, and roles and file rights. */
function DirectorMasters() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'work') as 'work' | 'tasks' | 'groups' | 'staff' | 'titles' | 'rights';
  const [clients, e1, reloadClients] = useLoad(() => api<Client[]>('/companies'));
  const [types, e2, reloadTypes] = useLoad(() => api<WorkType[]>('/work-types'));
  const [sets, e3, reloadSets] = useLoad(() => api<ClientSet[]>('/client-sets'));
  const [staff, e4, reloadStaff] = useLoad(() => api<Staff[]>('/users'));
  const [titles, e5, reloadTitles] = useLoad(() => api<Designation[]>('/designations'));
  const team = (staff ?? []).filter((s) => s.status === 'active' && (s.role === 'employee' || s.role === 'manager'));
  const ready = clients && types && sets && staff && titles;
  return (
    <>
      <PageHeader title="Masters" subtitle="What we do for each client, which staff see which clients, and each person's designation. Managers see every client unless you limit them under Client access; employees see their ticks plus their own tasks and clients they added." />
      <ErrorText error={e1 || e2 || e3 || e4 || e5} />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} items={[
        { value: 'work', label: 'Work types' },
        { value: 'tasks', label: 'Task names' },
        { value: 'groups', label: 'Client groups', count: sets?.length },
        { value: 'staff', label: 'Client access' },
        { value: 'titles', label: 'Designations', count: titles?.length },
        { value: 'rights', label: 'Roles & rights' },
      ]} />
      {!ready ? <LoadingRows rows={6} />
        : tab === 'work' ? <WorkTypes clients={clients} types={types} onChange={() => { reloadClients(); reloadTypes(); }} />
          : tab === 'tasks' ? <TaskNames />
          : tab === 'groups' ? <Groups clients={clients} sets={sets} team={team} onChange={reloadSets} />
            : tab === 'staff' ? <EmployeeAccess clients={clients} sets={sets} staff={staff.filter((s) => (s.role === 'employee' || s.role === 'manager') && s.status === 'active')} onChange={reloadStaff} />
              : tab === 'titles' ? <Designations titles={titles} staff={staff.filter((s) => s.status === 'active')} onChange={() => { reloadTitles(); reloadStaff(); }} />
                : <RolesAndRights onChange={reloadStaff} />}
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
    <div className="space-y-6">
      <Card title="Kinds of work" description="Tick these for each client below. The Clients page can then be filtered by them.">
        <div className="flex flex-wrap gap-2">
          {types.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-ink/[0.05] pl-3.5 pr-1 h-8 text-[13px] font-medium text-ink">
              {t.name}
              <button type="button" aria-label={`Remove ${t.name}`} onClick={() => remove(t)} className="grid place-items-center size-6 rounded-full text-slate-400 hover:bg-white hover:text-red-600"><X className="size-3.5" aria-hidden /></button>
            </span>
          ))}
        </div>
        <div className="flex gap-2 mt-4 max-w-md">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Valuation" aria-label="New kind of work" onKeyDown={(e) => { if (e.key === 'Enter' && name.trim().length >= 2) add(); }} />
          <Button icon={Plus} disabled={name.trim().length < 2} onClick={add}>Add</Button>
        </div>
        <ErrorText error={err} />
      </Card>
      <Card title="Clients" padded={false} actions={
        <div className="relative">
          <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients" aria-label="Search clients" className="pl-9 w-56! h-9!" />
        </div>
      }>
        {!shown.length ? <EmptyState icon={Users} title="No clients" /> : (
          <Table head={['Client', 'Work we do for them']}>
            {shown.map((c) => (
              <tr key={c.id}>
                <Td><div className="font-semibold text-ink">{c.legal_name}</div>{groupIfOther(c) && <div className="text-xs text-slate-500">{groupIfOther(c)}</div>}</Td>
                <Td><div className="flex flex-wrap gap-1.5">{types.map((t) => <Chip key={t.id} selected={current(c).includes(t.id)} onToggle={() => toggle(c, t.id)}>{t.name}</Chip>)}</div></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

function Groups({ clients, sets, team, onChange }: { clients: Client[]; sets: ClientSet[]; team: Staff[]; onChange: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [openId, setOpenId] = useState<string | null>(sets[0]?.id ?? null);
  const [name, setName] = useState('');
  const [err, setErr] = useState<unknown>();
  const create = async () => {
    setErr(undefined);
    try { const s = await api<ClientSet>('/client-sets', { body: { name: name.trim() } }); setName(''); toast(`Group ${s.name} created`); setOpenId(s.id); onChange(); } catch (e) { setErr(e); }
  };
  const open = sets.find((s) => s.id === openId);
  return (
    <div className="grid lg:grid-cols-[18rem_1fr] gap-6 items-start">
      <Card title="Groups" padded={false}>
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
        <div className="p-4 border-t border-line space-y-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Audit clients – North" aria-label="New group name" />
          <Button icon={FolderPlus} className="w-full" disabled={name.trim().length < 2} onClick={create}>New group</Button>
          <ErrorText error={err} />
        </div>
      </Card>
      {open ? <GroupEditor key={open.id} set={open} clients={clients} team={team} onSaved={onChange}
        onDelete={async () => {
          if (await confirm({ title: `Delete ${open.name}?`, body: 'Its staff lose the access this group gave them. Clients and documents are not affected.', confirmLabel: 'Delete group', danger: true })) {
            await api(`/client-sets/${open.id}`, { method: 'DELETE' }).then(() => { toast('Group deleted'); setOpenId(null); onChange(); }, (e) => toast((e as Error).message, 'error'));
          }
        }} />
        : <Card><EmptyState icon={Users} title="No group chosen">Create a group, tick its clients, then tick the staff who should see them.</EmptyState></Card>}
    </div>
  );
}

function GroupEditor({ set, clients, team, onSaved, onDelete }: { set: ClientSet; clients: Client[]; team: Staff[]; onSaved: () => void; onDelete: () => void }) {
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
    <Card title={set.name} description="Ticked staff see every ticked client, with their usual rights. Employees still cannot delete, move or change files."
      actions={<Button variant="ghost" icon={Trash2} onClick={onDelete}>Delete group</Button>}>
      <div className="space-y-6">
        <Field label="Group name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <div><h3 className="text-sm font-semibold text-ink mb-2">Clients in this group</h3>
          <PickList label="clients" items={clients.map((c) => ({ id: c.id, name: c.legal_name, hint: groupIfOther(c) }))} picked={picked} onChange={setPicked} /></div>
        <div><h3 className="text-sm font-semibold text-ink mb-2">Staff who get these clients</h3>
          <PickList label="staff" items={team.map((s) => ({ id: s.id, name: s.name, hint: s.role }))} picked={members} onChange={setMembers} /></div>
        <ErrorText error={err} />
        <div className="flex justify-end"><Button busy={busy} onClick={save} disabled={name.trim().length < 2}>Save group</Button></div>
      </div>
    </Card>
  );
}

function EmployeeAccess({ clients, sets, staff, onChange }: { clients: Client[]; sets: ClientSet[]; staff: Staff[]; onChange: () => void }) {
  const [who, setWho] = useState(staff[0]?.id ?? '');
  const person = staff.find((s) => s.id === who);
  return (
    <Card title="Clients each employee and manager can see" description="Tick clients for one person. They also see clients from their groups, clients they added or manage, and clients they have an open task for. Managers see every client until you limit them here.">
      {!staff.length ? <EmptyState icon={Users} title="No employees or managers yet" /> : (
        <div className="space-y-4">
          <Field label="Employee or manager">
            <Select value={who} onChange={(e) => setWho(e.target.value)}>{staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.role})</option>)}</Select>
          </Field>
          {person && <EmployeeTicks key={person.id} person={person} clients={clients} sets={sets} onSaved={onChange} />}
        </div>
      )}
    </Card>
  );
}

function EmployeeTicks({ person, clients, sets, onSaved }: { person: Staff; clients: Client[]; sets: ClientSet[]; onSaved: () => void }) {
  const toast = useToast();
  const [picked, setPicked] = useState(new Set(person.client_ids ?? []));
  const manager = person.role === 'manager';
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
        <p className="text-sm text-slate-600">Also through groups: {viaGroups.map((s) => <Badge key={s.id} tone="brand">{s.name}</Badge>)}</p>
      )}
      {manager && (
        <label className="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-500" checked={everyClient} onChange={(e) => setEveryClient(e.target.checked)} />
          <span className="text-sm text-ink">Sees every client
            <span className="block text-xs text-slate-500">Untick to limit {person.name} to the clients ticked below, plus their groups, clients they manage or added, and clients of their open tasks.</span></span>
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

interface Person { id: string; name: string; role: string; status: string; email: string | null; username: string | null; group_name: string | null; rights: Rights; custom: boolean }
const RIGHT_LABEL: Record<keyof Rights, string> = {
  view: 'View', edit: 'Review', move: 'Move files', moveFolder: 'Move folders', renameFile: 'Rename files', renameFolder: 'Rename folders',
  download: 'Download', downloadFolder: 'Download folders', delete: 'Delete files', deleteFolder: 'Delete folders',
};
const STAFF_RIGHTS = ['view', 'edit', 'move', 'moveFolder', 'renameFile', 'renameFolder', 'download', 'downloadFolder', 'delete', 'deleteFolder'] as const;
const CLIENT_RIGHTS = ['view', 'download', 'downloadFolder', 'delete'] as const;
const title = (role: string) => role[0].toUpperCase() + role.slice(1);

/** The director changes staff roles and ticks what each person, staff or client, may do with files. */
function RolesAndRights({ onChange }: { onChange: () => void }) {
  const me = useUser();
  const toast = useToast();
  const confirm = useConfirm();
  const [people, loadErr, reload] = useLoad(() => api<Person[]>('/rights'));
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'all' | 'staff' | 'client'>('all');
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
    if (await confirm({ title: `Make ${p.name} a ${role}?`, body: `Their file rights go back to the ${role} default. ${role === 'director' ? 'A director can do everything, including deleting files and changing other people\u2019s roles.' : ''}`, confirmLabel: `Make ${role}` })) {
      forget(p.id);
      save(async () => { await api(`/users/${p.id}/role`, { method: 'PUT', body: { role } }); onChange(); }, `${p.name} is now a ${role}`);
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
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-56 max-w-md">
          <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, client, email or role" aria-label="Search people" className="pl-9" />
        </div>
        <Select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Show" className="w-44">
          <option value="all">Staff and clients</option>
          <option value="staff">Staff only</option>
          <option value="client">Client logins only</option>
        </Select>
      </div>
      <ErrorText error={err} />
      {show !== 'client' && <Card title="Staff" padded={false}
        description="Change someone's role, and tick what they may do with client files. View = open files in the portal; Review = accept a file or ask the client to re-upload it; Move files = move them to another year or folder; Move folders = move a folder with everything in it; Rename files / folders = change their names; Download = save a copy; Download folders = save a whole folder as one .zip; Delete files = remove a file; Delete folders = remove a folder with every file in it. Everyone can upload and make folders. Directors always have every right.">
        {!staff.length ? <EmptyState icon={Users} title="Nothing matches" /> : (
        <Table head={['Name', 'Role', ...STAFF_RIGHTS.map((r) => RIGHT_LABEL[r]), '']}>
          {staff.map((p) => (
            <tr key={p.id}>
              <Td><div className="font-semibold text-ink">{p.name}{p.id === me.id && <span className="text-xs font-normal text-slate-400"> (you)</span>}</div><div className="text-xs text-slate-500">{p.username ?? p.email}</div></Td>
              <Td>
                <Select value={p.role} disabled={p.id === me.id} onChange={(e) => setRole(p, e.target.value)} aria-label={`Role for ${p.name}`} className="w-36">
                  {['director', 'manager', 'employee'].map((r) => <option key={r} value={r}>{title(r)}</option>)}
                </Select>
              </Td>
              {STAFF_RIGHTS.map((r) => box(p, r, p.role === 'director'))}
              {resetCell(p)}
            </tr>
          ))}
        </Table>
        )}
      </Card>}
      {show !== 'staff' && <Card title="Client logins" padded={false}
        description="What each client login may do with their own company's files. Delete lets them remove files they uploaded themselves, within 24 hours. Clients never move or rename.">
        {!clients.length ? <EmptyState icon={Users} title={q ? 'Nothing matches' : 'No client logins yet'} /> : (
          <Table head={['Name', 'Client', ...CLIENT_RIGHTS.map((r) => (r === 'delete' ? 'Delete own uploads' : RIGHT_LABEL[r])), '']}>
            {clients.map((p) => (
              <tr key={p.id}>
                <Td><div className="font-semibold text-ink">{p.name}</div><div className="text-xs text-slate-500">{p.username ?? p.email}</div></Td>
                <Td className="text-slate-600">{p.group_name}</Td>
                {CLIENT_RIGHTS.map((r) => box(p, r))}
                {resetCell(p)}
              </tr>
            ))}
          </Table>
        )}
      </Card>}
    </div>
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
