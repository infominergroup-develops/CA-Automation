import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Building2, ChevronRight, ClipboardList, FileUp, Layers, Plus, Search, Send, Trash2, UserPlus, Users } from 'lucide-react';
import { api, fmtDate, isPending } from '../api';
import { useClientPassword, useHasClientMaster, useHasTally, useUser } from '../auth';
import { DocumentsPanel } from '../components/DocumentsPanel';
import { GSTIN_RE, stateOf } from '../gst';
import { readClientSheet, type ImportRow } from '../clientImport';
import { ReportsPanel } from './Reports';
import {
  Alert, Badge, Button, Card, Chip, EmptyState, ErrorText, Field, Input, LoadingRows, Modal, PageHeader, Select, StatusBadge, Table, Tabs, Td, Textarea,
  useAction, useConfirm, useLoad, useToast,
} from '../components/ui';
import { TaskForm, TaskTable, type TaskRow } from './Tasks';
import { CONSTITUTIONS, constitutionOf, type Constitution } from '../constitution';
import { EditLogin, GiveGroupAccess, SetPassword, useToggleLogin, type Login } from '../components/LoginTools';

interface Company {
  id: string; legal_name: string; pan: string | null; gstin: string | null; tally_name: string | null; group_id: string;
  group_name: string; manager_name: string | null; pending_docs: number; open_tasks: number; work_types?: string[];
  manager_id?: string | null; approval?: 'pending' | null; gstins?: string[]; constitution?: Constitution | null;
}

/** GSTINs typed in one box, separated by commas, spaces or new lines. */
const splitGstins = (s: string) => [...new Set(s.toUpperCase().split(/[\s,;]+/).filter(Boolean))];

const Waiting = () => <Badge tone="amber" dot>Waiting for approval</Badge>;
export interface StaffUser { id: string; role: string; name: string; email: string; mobile: string; status: string; designation?: string | null; username?: string | null; super_admin?: boolean }

/** The client group, only when it is not just the company's own name again (it defaults to that). */
export const groupIfOther = (c: { legal_name: string; group_name: string }) =>
  c.group_name && c.group_name.trim().toLowerCase() !== c.legal_name.trim().toLowerCase() ? c.group_name : '';

export function Clients() {
  const u = useUser();
  const hasMaster = useHasClientMaster();
  const employee = u.role === 'employee';
  const [params, setParams] = useSearchParams();
  const [rows, err, reload, loading] = useLoad(() => api<Company[]>('/companies'));
  const adding = params.get('new') === '1';
  const setAdding = (v: boolean) => setParams(v ? { new: '1' } : {});
  const [q, setQ] = useState('');
  const [work, setWork] = useState('');
  const [types] = useLoad(() => (hasMaster ? api<{ id: string; name: string }[]>('/work-types') : Promise.resolve([])));
  const workName = (id: string) => types?.find((t) => t.id === id)?.name ?? id;
  const [importing, setImporting] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const shown = rows?.filter((c) => `${c.legal_name} ${c.group_name} ${(c.gstins ?? []).join(' ')} ${c.pan ?? ''}`.toLowerCase().includes(q.toLowerCase())
    && (!work || c.work_types?.includes(work)));
  return (
    <>
      <PageHeader title="Clients" subtitle={employee ? 'Clients you added or have an open task for.' : 'Every client company of the firm.'}
        actions={<>
          {!employee && <Button variant="secondary" icon={Layers} onClick={() => setGrouping(true)}>Make a client group</Button>}
          {!employee && <Button variant="secondary" icon={FileUp} onClick={() => setImporting(true)}>Import from Excel</Button>}
          <Button icon={Plus} onClick={() => setAdding(true)}>New client</Button>
        </>} />
      {importing && <ImportClients onClose={() => { setImporting(false); reload(); }} />}
      {grouping && <MakeGroup companies={rows ?? []} onClose={() => setGrouping(false)} onDone={() => { setGrouping(false); reload(); }} />}
      <Card padded={false} title={`${rows?.length ?? '–'} companies`} actions={<>
        <div className="relative">
          <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input placeholder="Search name, GSTIN or PAN" aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9 w-64! h-9!" />
        </div>
        {!!types?.length && (
          <Select value={work} onChange={(e) => setWork(e.target.value)} aria-label="Filter by work" className="w-auto! h-9!">
            <option value="">All work</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        )}
      </>}>
        {err ? <div className="p-5"><ErrorText error={err} /></div> : loading && !rows ? <div className="p-5"><LoadingRows /></div> : !shown?.length ? (
          <EmptyState icon={Building2} title={q ? 'No clients match' : 'No clients yet'} action={!q && <Button icon={Plus} onClick={() => setAdding(true)}>Add your first client</Button>}>
            {q ? 'Try a different name, GSTIN or PAN.' : 'Add a client to start collecting documents and assigning work.'}
          </EmptyState>
        ) : (
          <>
            <div className="hidden md:block">
              <Table head={['Company', 'GSTIN', ...(employee ? [] : ['Manager', 'Open tasks', 'Docs to check']), '']}>
                {shown.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70 transition-colors">
                    <Td>
                      <Link to={`/company/${c.id}`} className="font-semibold text-ink hover:text-brand-700">{c.legal_name}</Link>
                      {c.approval === 'pending' && <div className="mt-1"><Waiting /></div>}
                      {groupIfOther(c) && <div className="text-xs text-slate-500">Group · {groupIfOther(c)}</div>}
                      {!!c.work_types?.length && <div className="flex flex-wrap gap-1 mt-1">{c.work_types.map((w) => <Badge key={w} tone="slate">{workName(w)}</Badge>)}</div>}
                    </Td>
                    <Td className="font-mono text-xs text-slate-600">{c.gstin ?? '—'}{(c.gstins?.length ?? 0) > 1 && <span className="font-sans text-slate-400"> +{c.gstins!.length - 1} more</span>}</Td>
                    {!employee && (
                      <>
                        <Td>{c.manager_name ?? <span className="text-slate-400">Unassigned</span>}</Td>
                        <Td className="tabular-nums">{c.open_tasks}</Td>
                        <Td>{c.pending_docs ? <Badge tone="amber" dot>{c.pending_docs} pending</Badge> : <span className="text-slate-400">—</span>}</Td>
                      </>
                    )}
                    <Td className="text-right"><Link to={`/company/${c.id}`} aria-label={`Open ${c.legal_name}`} className="inline-grid place-items-center size-8 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-ink"><ChevronRight className="size-4" /></Link></Td>
                  </tr>
                ))}
              </Table>
            </div>
            <ul className="md:hidden divide-y divide-line">
              {shown.map((c) => (
                <li key={c.id}>
                  <Link to={`/company/${c.id}`} className="flex items-center gap-3 px-5 py-3.5">
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink truncate">{c.legal_name}</span>
                      {c.approval === 'pending' && <span className="block mt-1"><Waiting /></span>}
                      <span className="block text-xs text-slate-500">{employee ? groupIfOther(c) : `${c.open_tasks} open tasks · ${c.manager_name ?? 'Unassigned'}`}</span>
                    </span>
                    {!!c.pending_docs && <Badge tone="amber" dot>{c.pending_docs}</Badge>}
                    <ChevronRight className="size-4 text-slate-300" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      {adding && <NewClient onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    </>
  );
}

function NewClient({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const u = useUser();
  const toast = useToast();
  const [staff] = useLoad(() => api<StaffUser[]>('/users'));
  const clientPassword = useClientPassword();
  const managerial = u.role === 'director' || u.role === 'manager';
  // Another firm of an owner who is already a client goes into their group, so their one login opens it too.
  const [existing] = useLoad(() => (managerial ? api<Company[]>('/companies') : Promise.resolve([] as Company[])));
  const groups = clientGroups(existing ?? []);
  const [intoGroup, setIntoGroup] = useState('');
  const [f, setF] = useState({ legal_name: '', constitution: '', pan: '', gstin: '', tally_name: '', manager_id: '', name: '', mobile: '', email: '', password: '', username: '' });
  const hasMaster = useHasClientMaster();
  const [types] = useLoad(() => (hasMaster ? api<{ id: string; name: string }[]>('/work-types') : Promise.resolve([])));
  const [work, setWork] = useState<string[]>([]);
  // Some clients only have their files kept here; they get a login only when the firm wants to share the portal.
  const [withLogin, setWithLogin] = useState(true);
  const loginMissing = !intoGroup && withLogin && (!f.name || !f.mobile || !f.email || (clientPassword && !f.password));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      const company = { legal_name: f.legal_name, constitution: f.constitution || undefined, pan: f.pan, gstin: splitGstins(f.gstin)[0] ?? '', gstins: splitGstins(f.gstin).slice(1), tally_name: f.tally_name || undefined, manager_id: f.manager_id || undefined };
      if (intoGroup) {
        await api(`/clients/${intoGroup}/companies`, { body: { ...company, ...(work.length && { work_types: work }) } }).then(
          () => toast(`${f.legal_name} added to ${groups.find((g) => g.id === intoGroup)?.name}. Its logins open this firm too.`),
          (e) => { if (!isPending(e)) throw e; toast(e.message, 'info'); });
        return onDone();
      }
      const made = await api<{ username: string | null; pending: boolean }>('/clients', {
        body: {
          company,
          ...(withLogin && { contact: { name: f.name, mobile: f.mobile, email: f.email, username: f.username.trim(), ...(clientPassword && { password: f.password }) } }),
          ...(work.length && { work_types: work }),
        },
      });
      toast(made.pending ? `${f.legal_name} added. It opens once its manager or a director approves it${withLogin ? `; then ${f.name} can sign in with the username ${made.username}` : ''}.`
        : withLogin ? `${f.legal_name} added. ${f.name} signs in with the username ${made.username}${clientPassword ? ' and the password you set' : ''}.`
          : `${f.legal_name} added without a portal login. You can add one later under Client logins.`);
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="New client" description="Creates the company, and a portal login for the client contact if you want one." onClose={onClose} wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={save} disabled={!f.legal_name || !f.constitution || loginMissing || (u.role === 'employee' && !f.manager_id)}>Create client</Button></>}>
      <div className="space-y-6">
        <fieldset>
          <legend className="text-[13px] font-semibold uppercase tracking-wide text-slate-500 mb-3">Company</legend>
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Legal name"><Input value={f.legal_name} onChange={set('legal_name')} placeholder="e.g. Sharma Traders Pvt Ltd" /></Field>
            {managerial && !!groups.length && (
              <Field label="Client group" hint={intoGroup ? 'The group’s logins open this firm too: no new login is needed.' : 'An owner with several firms? Pick their group so one login opens all of them.'}>
                <Select value={intoGroup} onChange={(e) => {
                  // The firm usually has the same relationship manager as the owner's other firms.
                  setIntoGroup(e.target.value);
                  setF({ ...f, manager_id: existing?.find((c) => c.group_id === e.target.value && c.manager_id)?.manager_id ?? f.manager_id });
                }}>
                  <option value="">None: a client on its own</option>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.count} {g.count === 1 ? 'firm' : 'firms'}</option>)}
                </Select>
              </Field>
            )}
            <Field label="Constitution">
              <Select value={f.constitution} onChange={set('constitution')}>
                <option value="">Choose…</option>
                {CONSTITUTIONS.map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
            </Field>
            <Field label="PAN" optional><Input value={f.pan} onChange={set('pan')} maxLength={10} className="uppercase font-mono" placeholder="AAAAA9999A" /></Field>
            <Field label="GSTIN" optional hint="Registered in more than one state? Enter each, separated by commas.">
              <Input value={f.gstin} onChange={set('gstin')} maxLength={400} className="uppercase font-mono" placeholder="09AAAAA9999A1Z5" />
            </Field>
            {u.role !== 'manager' && (
              <Field label="Relationship manager">
                <Select value={f.manager_id} onChange={set('manager_id')}>
                  <option value="">Choose…</option>
                  {staff?.filter((s) => s.role !== 'employee' && s.status === 'active').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
        </fieldset>
        {!!types?.length && (
          <fieldset>
            <legend className="text-[13px] font-semibold uppercase tracking-wide text-slate-500 mb-3">Work we do for them <span className="normal-case font-normal tracking-normal">(optional)</span></legend>
            <div className="flex flex-wrap gap-1.5">
              {types.map((t) => <Chip key={t.id} selected={work.includes(t.id)} onToggle={() => setWork((w) => (w.includes(t.id) ? w.filter((x) => x !== t.id) : [...w, t.id]))}>{t.name}</Chip>)}
            </div>
          </fieldset>
        )}
        {!intoGroup && <fieldset>
          <legend className="text-[13px] font-semibold uppercase tracking-wide text-slate-500 mb-3">Client login</legend>
          <label className="flex items-start gap-3 mb-4 cursor-pointer">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-500" checked={withLogin} onChange={(e) => setWithLogin(e.target.checked)} />
            <span className="text-sm text-ink">Give this client a login to the portal
              <span className="block text-xs text-slate-500">Untick to only keep their files here. You can add a login later under Client logins.</span></span>
          </label>
          {withLogin && <div className="grid sm:grid-cols-3 gap-4">
            <Field label="Contact name"><Input value={f.name} onChange={set('name')} /></Field>
            <Field label="Mobile"><Input value={f.mobile} onChange={set('mobile')} inputMode="tel" placeholder="98765 43210" /></Field>
            <Field label="Email"><Input value={f.email} onChange={set('email')} type="email" /></Field>
            <Field label="Username" optional hint="Optional. Made from the email when left empty. Email and mobile can be shared with other logins; the username cannot."><Input value={f.username} onChange={set('username')} autoComplete="off" placeholder="e.g. ravi.mehta" /></Field>
            {clientPassword && <Field label="Password" hint="At least 12 characters, letters and numbers. Share it with the client privately."><Input value={f.password} onChange={set('password')} type="password" autoComplete="new-password" /></Field>}
          </div>}
        </fieldset>}
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

/** Every client group, from the clients list, with how many firms it has. */
function clientGroups(companies: Company[]) {
  const by = new Map<string, { id: string; name: string; count: number }>();
  for (const c of companies) {
    const g = by.get(c.group_id) ?? { id: c.group_id, name: c.group_name || c.legal_name, count: 0 };
    g.count++;
    by.set(c.group_id, g);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Puts a firm under another client group, so that group's login opens it (one login for all of an owner's firms). */
function ChangeGroup({ company, onClose, onDone }: { company: Company; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [companies] = useLoad(() => api<Company[]>('/companies'));
  const groups = clientGroups(companies ?? []).filter((g) => g.id !== company.group_id);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/companies/${company.id}/group`, { method: 'PUT', body: { group_id: to } });
      toast(`${company.legal_name} is now in ${groups.find((g) => g.id === to)?.name}`);
      onDone();
    } catch (e) { if (isPending(e)) { toast((e as Error).message, 'info'); onDone(); } else setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Change ${company.legal_name}'s group`} onClose={onClose}
      description="Logins of the new group open this firm, so an owner with several firms needs only one login. Logins of the old group no longer see it; if no firm is left in the old group, its logins move to the new group too."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!to} onClick={save}>Move</Button></>}>
      <div className="space-y-4">
        <Field label="New client group">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose a group</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.count} {g.count === 1 ? 'firm' : 'firms'}</option>)}
          </Select>
        </Field>
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

/** Puts two or more firms of one owner or family into a new client group, so one login can open them all. */
function MakeGroup({ companies, onClose, onDone }: { companies: Company[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const shown = companies.filter((c) => `${c.legal_name} ${c.group_name} ${c.pan ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api('/client-groups', { body: { name: name.trim(), company_ids: picked } });
      toast(`Client group ${name.trim()} made with ${picked.length} firms`);
      onDone();
    } catch (e) { if (isPending(e)) { toast((e as Error).message, 'info'); onDone(); } else setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Make a client group" onClose={onClose}
      description="For an owner or family with several firms. A group needs at least two clients. Each firm leaves the group it is in now; logins of a group left empty move to the new one."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={name.trim().length < 2 || picked.length < 2} onClick={save}>Make group</Button></>}>
      <div className="space-y-4">
        <Field label="Group name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Gupta Family" /></Field>
        <Field label={`Clients (${picked.length} chosen, at least 2)`}>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or PAN" aria-label="Search clients" className="mb-2" />
          <ul className="max-h-72 overflow-y-auto rounded-xl ring-1 ring-ink/10 divide-y divide-line">
            {shown.map((c) => (
              <li key={c.id}>
                <label className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 cursor-pointer">
                  <input type="checkbox" className="size-4 accent-brand-500" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
                  <span className="text-sm text-ink">{c.legal_name}</span>
                  {groupIfOther(c) && <span className="text-xs text-slate-500">now in {c.group_name}</span>}
                </label>
              </li>
            ))}
            {!shown.length && <li className="px-4 py-3 text-sm text-slate-500">Nothing matches.</li>}
          </ul>
        </Field>
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

/* ---------- Company page (staff and client) ---------- */

export function CompanyPage() {
  return useUser().role === 'client' ? <ClientCompany /> : <StaffCompany />;
}

function StaffCompany() {
  const { id } = useParams();
  const u = useUser();
  const managerial = u.role === 'director' || u.role === 'manager';
  const [data, err, reload] = useLoad(() => managerial
    ? api<{ company: Company; contacts: (Login & { linked?: boolean })[] }>(`/companies/${id}`)
    : api<Company[]>('/companies').then((cs) => ({ company: cs.find((c) => c.id === id)!, contacts: [] })), [id]);
  const [tasks, , reloadTasks] = useLoad(() => api<TaskRow[]>(`/tasks?company_id=${id}`), [id]);
  const [params, setParams] = useSearchParams();
  const hasTally = useHasTally();
  const tab = (params.get('tab') ?? 'docs') as 'docs' | 'reports' | 'tasks' | 'contacts';
  const setTab = (t: typeof tab) => setParams(t === 'docs' ? {} : { tab: t }, { replace: true });
  const [newTask, setNewTask] = useState(false);
  const [addContact, setAddContact] = useState(false);
  const [settingPassword, setSettingPassword] = useState<{ id: string; name: string } | null>(null);
  const [editingLogin, setEditingLogin] = useState<Login | null>(null);
  const [givingAccess, setGivingAccess] = useState(false);
  const [changingGroup, setChangingGroup] = useState(false);
  const [editingGst, setEditingGst] = useState(false);
  const clientPassword = useClientPassword();
  const c = data?.company;
  const nav = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const toggleLogin = useToggleLogin(() => reload());
  const removeAccess = async (p: Login) => {
    if (!(await confirm({ title: `Remove ${p.name}'s access to this client group?`, body: 'They keep their own client group and login; they are signed out so the change takes effect at once.', confirmLabel: 'Remove access', danger: true }))) return;
    try { await api(`/clients/${c!.group_id}/users/${p.id}/access`, { method: 'PUT', body: { on: false } }); toast('Access removed'); reload(); }
    catch (e) { toast((e as Error).message, 'error'); }
  };
  const canDecide = !!c && (u.role === 'director' || (u.role === 'manager' && c.manager_id === u.id));
  const decide = async (decision: 'approve' | 'reject') => {
    if (decision === 'reject' && !(await confirm({ title: `Turn down ${c!.legal_name}?`, body: 'The client is removed, with any login made for it.', confirmLabel: 'Turn down', danger: true }))) return;
    try {
      await api(`/companies/${id}/approval`, { body: { decision } });
      toast(decision === 'approve' ? `${c!.legal_name} approved` : `${c!.legal_name} turned down`);
      if (decision === 'approve') reload(); else nav('/clients');
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${c!.legal_name}?`, body: 'The client leaves the portal: its open tasks are cancelled, its schedules stop, and its login stops if it has no other company. Its files are kept, encrypted and out of reach, for the legal retention period.', confirmLabel: 'Delete client', danger: true }))) return;
    try {
      await api(`/companies/${id}`, { method: 'DELETE' });
      toast(`${c!.legal_name} deleted`);
      nav('/clients');
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  if (err) return <ErrorText error={err} />;
  if (!c) return <LoadingRows rows={6} />;
  return (
    <>
      <PageHeader back={{ to: '/clients', label: 'Clients' }}
        title={<span className="flex items-center gap-3"><span className="grid place-items-center size-11 rounded-xl bg-brand-50 text-brand-700 shrink-0"><Building2 className="size-5" aria-hidden /></span>{c.legal_name}</span>}
        subtitle={
          <span className="flex flex-wrap gap-2 mt-1">
            {groupIfOther(c) && <Badge>Group · {groupIfOther(c)}</Badge>}
            {managerial && <button type="button" onClick={() => setChangingGroup(true)} className="text-xs font-semibold text-brand-700 hover:underline">Change group</button>}
            {gstinsOf(c).map((g) => <Badge key={g}>{stateOf(g)} · <span className="font-mono">{g}</span></Badge>)}
            {managerial && <button type="button" onClick={() => setEditingGst(true)} className="text-xs font-semibold text-brand-700 hover:underline">{gstinsOf(c).length ? 'Edit GST numbers' : 'Add GST numbers'}</button>}
            {managerial ? <ConstitutionPicker companyId={c.id} value={c.constitution ?? null} onDone={reload} />
              : c.constitution && <Badge>{c.constitution}</Badge>}
            {c.pan && <Badge><span className="font-mono">PAN {c.pan}</span></Badge>}
            {c.manager_name && <Badge tone="brand">Manager · {c.manager_name}</Badge>}
          </span>
        }
        actions={managerial && (
          <>
            {u.role === 'director' && <Button variant="secondary" icon={Trash2} onClick={remove}>Delete client</Button>}
            <Button icon={Plus} onClick={() => setNewTask(true)}>New task</Button>
          </>
        )} />
      {c.approval === 'pending' && (
        <Alert tone="warning" title="Waiting for approval">
          {canDecide ? (
            <span className="flex flex-wrap items-center gap-3 mt-1">
              An employee added this client. Its files, tasks and login open once you approve it.
              <Button size="sm" onClick={() => decide('approve')}>Approve</Button>
              <Button size="sm" variant="secondary" onClick={() => decide('reject')}>Turn down</Button>
            </span>
          ) : 'Its manager or a director needs to approve it. Until then its files and tasks stay closed.'}
        </Alert>
      )}
      <Tabs value={tab} onChange={setTab} items={[
        { value: 'docs', label: 'Documents' },
        ...(hasTally ? [{ value: 'reports' as const, label: 'Reports' }] : []),
        { value: 'tasks', label: 'Tasks', count: tasks?.length },
        ...(managerial ? [{ value: 'contacts' as const, label: 'Client logins', count: data.contacts.length }] : []),
      ]} />
      {tab === 'docs' && <DocumentsPanel companyId={c.id} />}
      {hasTally && tab === 'reports' && <ReportsPanel companyId={c.id} />}
      {tab === 'tasks' && <Card padded={false}>{tasks && <TaskTable rows={tasks} onChanged={reloadTasks} />}</Card>}
      {tab === 'contacts' && (
        <Card title="People who can sign in for this client" padded={false}
          description="Logins marked “Given access” were made for another client group and can open this one too."
          actions={<>
            <Button variant="secondary" onClick={() => setGivingAccess(true)}>Give an existing login access</Button>
            <Button variant="secondary" icon={UserPlus} onClick={() => setAddContact(true)}>Add login</Button>
          </>}>
          {!data.contacts.length ? <EmptyState icon={Users} title="No logins yet">Their files are kept here, but nobody from this client can sign in. Add a login when you want to share the portal with them.</EmptyState> : (
            <Table head={['Name', 'Username', 'Mobile', 'Email', 'Status', '']}>
              {data.contacts.map((p) => (
                <tr key={p.id}>
                  <Td className="font-medium text-ink">{p.name}{p.linked && <div><Badge tone="brand">Given access</Badge></div>}</Td><Td className="font-mono text-xs">{p.username ?? '—'}</Td><Td className="tabular-nums">{p.mobile}</Td><Td>{p.email ?? '—'}</Td><Td><StatusBadge status={p.status} /></Td>
                  <Td className="text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => setEditingLogin(p)}>Edit</Button>
                    {clientPassword && <Button size="sm" variant="ghost" onClick={() => setSettingPassword(p)}>Set password</Button>}
                    {p.linked
                      ? <Button size="sm" variant="secondary" onClick={() => removeAccess(p)}>Remove access</Button>
                      : <Button size="sm" variant={p.status === 'active' ? 'danger' : 'secondary'} onClick={() => toggleLogin(p)}>{p.status === 'active' ? 'Disable' : 'Enable'}</Button>}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {newTask && <TaskForm companyId={c.id} onClose={() => setNewTask(false)} onDone={() => { setNewTask(false); reloadTasks(); setTab('tasks'); }} />}
      {editingGst && <GstEditor companyId={c.id} gstins={gstinsOf(c)} onClose={() => setEditingGst(false)} onDone={() => { setEditingGst(false); reload(); }} />}
      {addContact && <AddContact groupId={c.group_id} onClose={() => setAddContact(false)} onDone={() => { setAddContact(false); reload(); }} />}
      {settingPassword && <SetPassword who={settingPassword} onClose={() => setSettingPassword(null)} />}
      {editingLogin && <EditLogin login={editingLogin} onClose={() => setEditingLogin(null)} onDone={() => { setEditingLogin(null); reload(); }} />}
      {changingGroup && <ChangeGroup company={c} onClose={() => setChangingGroup(false)} onDone={() => { setChangingGroup(false); reload(); }} />}
      {givingAccess && <GiveGroupAccess groupId={c.group_id} already={data.contacts.map((p) => p.id)} onClose={() => setGivingAccess(false)} onDone={() => { setGivingAccess(false); reload(); }} />}
    </>
  );
}

function AddContact({ groupId, onClose, onDone }: { groupId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const clientPassword = useClientPassword();
  const [f, setF] = useState({ name: '', mobile: '', email: '', password: '', username: '' });
  const [err, setErr] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      const made = await api<{ username: string }>(`/clients/${groupId}/users`, { body: { ...f, username: f.username.trim(), password: clientPassword ? f.password : undefined } });
      toast(`${f.name} signs in with the username ${made.username}.`); onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Add client login" description="This person will see every company in the client group." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={save} disabled={!f.name || !f.mobile || !f.email || (clientPassword && !f.password)}>Add login</Button></>}>
      <div className="space-y-4">
        <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mobile"><Input value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} inputMode="tel" /></Field>
        <Field label="Email"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} type="email" /></Field>
        <Field label="Username" optional hint="Optional. Made from the email when left empty. Email and mobile can be shared with other logins; the username cannot."><Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" placeholder="e.g. ravi.mehta" /></Field>
        {clientPassword && <Field label="Password" hint="At least 12 characters, letters and numbers. Share it with the client privately."><Input value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} type="password" autoComplete="new-password" /></Field>}
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

interface ClientTask { id: string; title: string; type: string; period: string | null; status: string; updated_at: string; client_note: string | null; company: string }

function ClientCompany() {
  const { id } = useParams();
  const [companies] = useLoad(() => api<{ id: string; legal_name: string; gstin: string | null }[]>('/companies'));
  const [tasks, , reload] = useLoad(() => api<ClientTask[]>('/tasks'), [id]);
  const [asking, setAsking] = useState(false);
  const [params, setParams] = useSearchParams();
  const hasTally = useHasTally();
  const tab = (params.get('tab') ?? (hasTally ? 'reports' : 'docs')) as 'reports' | 'docs' | 'work';
  const setTab = (t: typeof tab) => setParams({ tab: t }, { replace: true });
  const c = companies?.find((x) => x.id === id);
  return (
    <>
      <PageHeader back={{ to: '/', label: 'Home' }} title={c?.legal_name ?? 'Company'} subtitle={c?.gstin && <span className="font-mono">GSTIN {c.gstin}</span>}
        actions={<Button variant="dark" icon={Send} onClick={() => setAsking(true)}>Raise a request</Button>} />
      <Tabs value={tab} onChange={setTab} items={[...(hasTally ? [{ value: 'reports' as const, label: 'Reports' }] : []), { value: 'docs', label: 'Documents' }, { value: 'work', label: 'Work status' }]} />
      {id && hasTally && tab === 'reports' && <ReportsPanel companyId={id} />}
      {id && tab === 'docs' && <DocumentsPanel companyId={id} />}
      {tab === 'work' && <div className="max-w-2xl"><ClientTasks tasks={tasks?.filter((t) => t.company === c?.legal_name)} /></div>}
      {asking && id && <RaiseRequest companyId={id} onClose={() => setAsking(false)} onDone={() => { setAsking(false); reload(); }} />}
    </>
  );
}

export function ClientTasks({ tasks }: { tasks?: ClientTask[] }) {
  return (
    <Card title="Work status" description="What we are doing for you">
      {!tasks ? <LoadingRows rows={3} /> : !tasks.length ? <EmptyState icon={ClipboardList} title="No work items yet">Raise a request and it will appear here.</EmptyState> : (
        <ul className="space-y-3">
          {tasks.map((t) => (
            <li key={t.id} className="rounded-2xl ring-1 ring-ink/[0.07] bg-white p-4">
              <div className="flex justify-between gap-3 items-start">
                <div className="text-sm font-semibold text-ink">{t.title}</div>
                <StatusBadge status={t.status} />
              </div>
              <div className="text-xs text-slate-500 mt-1">{t.type}{t.period ? ` · ${t.period}` : ''} · updated {fmtDate(t.updated_at)}</div>
              {t.client_note && <p className="text-sm text-emerald-900 mt-3 bg-emerald-50 rounded-lg px-3 py-2">{t.client_note}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function RaiseRequest({ companyId, onClose, onDone }: { companyId?: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [companies] = useLoad(() => api<{ id: string; legal_name: string }[]>('/companies'));
  const [f, setF] = useState({ company_id: companyId ?? '', title: '', details: '' });
  const [err, setErr] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await api('/tasks/request', { body: { ...f, company_id: f.company_id || (companies?.length === 1 ? companies[0].id : '') } }); toast('Request sent. Your CA team will pick it up shortly.'); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Raise a request" description="Tell us what you need. You can track it under Requests & status." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} icon={Send} onClick={save} disabled={!(f.company_id || companies?.length === 1) || f.title.trim().length < 3}>Send request</Button></>}>
      <div className="space-y-4">
        {!companyId && (companies?.length ?? 0) > 1 && (
          <Field label="Company">
            <Select value={f.company_id} onChange={(e) => setF({ ...f, company_id: e.target.value })}>
              <option value="">Choose…</option>{companies?.map((c) => <option key={c.id} value={c.id}>{c.legal_name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="What do you need?"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. CA certificate for bank loan" /></Field>
        <Field label="Details" optional><Textarea value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} placeholder="Deadline, bank name, anything that helps" /></Field>
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

export function ClientRequests() {
  const [tasks, , reload] = useLoad(() => api<ClientTask[]>('/tasks'));
  const [asking, setAsking] = useState(false);
  const open = tasks?.filter((t) => t.status !== 'Completed' && t.status !== 'Cancelled');
  const done = tasks?.filter((t) => t.status === 'Completed');
  return (
    <>
      <PageHeader title="Requests & status" subtitle="Everything we are working on for you, and what is complete."
        actions={<Button variant="dark" icon={Send} onClick={() => setAsking(true)}>Raise a request</Button>} />
      <div className="grid lg:grid-cols-2 gap-6">
        <ClientTasks tasks={open} />
        <Card title="Completed">
          {!done ? <LoadingRows rows={2} /> : !done.length ? <EmptyState icon={ClipboardList} title="Nothing completed yet" /> : (
            <ul className="space-y-3">{done.map((t) => (
              <li key={t.id} className="rounded-2xl ring-1 ring-ink/[0.07] bg-white p-4">
                <div className="flex justify-between gap-3"><span className="text-sm font-semibold text-ink">{t.title}</span><StatusBadge status={t.status} /></div>
                {t.client_note && <p className="text-sm text-slate-600 mt-2">{t.client_note}</p>}
                <div className="text-xs text-slate-400 mt-1">{fmtDate(t.updated_at)}</div>
              </li>
            ))}</ul>
          )}
        </Card>
      </div>
      {asking && <RaiseRequest onClose={() => setAsking(false)} onDone={() => { setAsking(false); reload(); }} />}
    </>
  );
}

const gstinsOf = (c: { gstin: string | null; gstins?: string[] }) => (c.gstins?.length ? c.gstins : c.gstin ? [c.gstin] : []);

/** A client's GST registrations, one per state; the first is the main one. */
/** A client's constitution in its header; directors and managers change it here, which is recorded in the audit trail. */
function ConstitutionPicker({ companyId, value, onDone }: { companyId: string; value: Constitution | null; onDone: () => void }) {
  const { busy, run } = useAction();
  const change = (v: string) => run(() => api(`/companies/${companyId}/constitution`, { method: 'PUT', body: { constitution: v || null } }), 'Constitution saved').then(onDone);
  return (
    <Select value={value ?? ''} disabled={busy} onChange={(e) => change(e.target.value)} aria-label="Constitution" className={`h-7! w-auto! py-0! text-xs! ${value ? '' : 'text-amber-700!'}`}>
      <option value="">Constitution not set</option>
      {CONSTITUTIONS.map((k) => <option key={k} value={k}>{k}</option>)}
    </Select>
  );
}

function GstEditor({ companyId, gstins, onClose, onDone }: { companyId: string; gstins: string[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(gstins.join('\n'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const list = splitGstins(text);
  const bad = list.filter((g) => !GSTIN_RE.test(g));
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await api(`/companies/${companyId}/gstins`, { method: 'PUT', body: { gstins: list } }); toast('GST numbers saved'); onDone(); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="GST numbers" description="One per state the client is registered in. The first is the main one." onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!!bad.length} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="GSTINs" hint="One per line." error={bad.length ? `Not a valid GSTIN: ${bad.join(', ')}` : undefined}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className="font-mono uppercase" placeholder={'09AAAAA9999A1Z5\n27AAAAA9999A1Z3'} />
        </Field>
        {!!list.length && !bad.length && (
          <ul className="text-sm text-slate-600 space-y-1">{list.map((g) => <li key={g}>{stateOf(g)} · <span className="font-mono">{g}</span></li>)}</ul>
        )}
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

type ImportResult = 'added' | string;

/** Adds clients from an Excel list (name, GSTIN, PAN), without portal logins. Existing clients are skipped, not changed. */
function ImportClients({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<ImportRow[]>();
  const [err, setErr] = useState<unknown>();
  const [done, setDone] = useState<Record<number, ImportResult>>({});
  const [busy, setBusy] = useState(false);
  const read = async (file: File | undefined) => {
    setErr(undefined); setRows(undefined); setDone({});
    if (!file) return;
    try {
      const X = await import('xlsx');
      const wb = X.read(await file.arrayBuffer());
      setRows(readClientSheet(X.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' })));
    } catch (e) { setErr(e); }
  };
  const ready = rows?.filter((r) => !r.problem && !done[r.line]) ?? [];
  const run = async () => {
    setBusy(true);
    const out: Record<number, ImportResult> = { ...done };
    for (const r of ready) {
      try {
        await api('/clients', { body: { group_name: r.name, company: { legal_name: r.name, constitution: constitutionOf(r.constitution) || undefined, pan: r.pan, gstin: r.gstins[0] ?? '', gstins: r.gstins.slice(1) } } });
        out[r.line] = 'added';
      } catch (e) { out[r.line] = (e as Error).message; }
      setDone({ ...out });
    }
    setBusy(false);
    const added = Object.values(out).filter((v) => v === 'added').length;
    toast(`${added} client${added === 1 ? '' : 's'} added${added < ready.length ? `; ${ready.length - added} skipped (see the list)` : ''}.`);
  };
  const status = (r: ImportRow) => r.problem ? <Badge tone="red">{r.problem}</Badge>
    : done[r.line] === 'added' ? <Badge tone="green" dot>Added</Badge>
      : done[r.line] ? <Badge tone="amber">{done[r.line]}</Badge> : <span className="text-slate-400">Ready</span>;
  return (
    <Modal title="Import clients from Excel" wide="full" onClose={onClose}
      description="Columns needed: the client name, and if you have them constitution, GSTIN and PAN. Each row becomes a client without a portal login; a login can be added later. Clients that already exist (same name or GSTIN) are skipped."
      footer={<><Button variant="ghost" onClick={onClose}>Close</Button><Button busy={busy} disabled={!ready.length} onClick={run}>{ready.length ? `Add ${ready.length} client${ready.length === 1 ? '' : 's'}` : 'Nothing to add'}</Button></>}>
      <div className="space-y-4">
        <Input type="file" accept=".xlsx,.xls,.csv" aria-label="Excel file" onChange={(e) => read(e.target.files?.[0])} />
        <ErrorText error={err} />
        {rows && (rows.length ? (
          <Table head={['Row', 'Client name', 'Constitution', 'GSTIN', 'PAN', '']} label="Clients to import">
            {rows.map((r) => (
              <tr key={r.line}>
                <Td className="text-slate-500 tabular-nums">{r.line}</Td>
                <Td className="font-semibold text-ink">{r.name}</Td>
                <Td className="text-xs">{constitutionOf(r.constitution) || <span className="text-slate-400">Not given</span>}</Td>
                <Td className="font-mono text-xs">{r.gstins.length ? r.gstins.map((g) => <div key={g}>{g} <span className="font-sans text-slate-500">{GSTIN_RE.test(g) ? stateOf(g) : ''}</span></div>) : '—'}</Td>
                <Td className="font-mono text-xs">{r.pan || '—'}</Td>
                <Td>{status(r)}</Td>
              </tr>
            ))}
          </Table>
        ) : <p className="text-sm text-slate-500">No client rows found in the first sheet.</p>)}
      </div>
    </Modal>
  );
}
