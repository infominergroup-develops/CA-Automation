import { useState } from 'react';
import { Plus, Search, Share2, Target, Trash2 } from 'lucide-react';
import { api, fmtDate, fmtDateTime } from '../api';
import { useUser } from '../auth';
import {
  Badge, Button, Card, EmptyState, ErrorText, Field, Input, LoadingRows, Modal, PageHeader, Select, Table, Tabs, Td, Textarea,
  useConfirm, useLoad, useToast, type Tone,
} from '../components/ui';
import type { StaffUser } from './Clients';

type Status = 'new' | 'contacted' | 'proposal' | 'negotiation' | 'won' | 'lost';
const STATUS: Record<Status, [Tone, string]> = {
  new: ['slate', 'New'], contacted: ['blue', 'Contacted'], proposal: ['brand', 'Proposal sent'],
  negotiation: ['amber', 'Negotiation'], won: ['green', 'Won'], lost: ['red', 'Lost'],
};
interface Followup { at: string; by_name: string | null; note: string; next_followup: string | null }
interface Lead {
  id: string; name: string; contact_person: string | null; mobile: string | null; email: string | null; city: string | null;
  service: string; source: string | null; status: Status; value: number | null; assigned_to: string | null; assigned_name: string | null;
  start_date: string; next_followup: string | null; close_date: string | null; notes: string | null;
  followups: Followup[]; created_by_name: string | null; created_at: string;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const closed = (l: Lead) => l.status === 'won' || l.status === 'lost';
const rupees = (n: number | null) => (n == null ? '—' : `₹${n.toLocaleString('en-IN')}`);

/** Prospective clients and their follow-ups. Directors and managers manage it and share it with chosen staff. */
export function Leads() {
  const me = useUser();
  const level = me.leads ?? null;
  const canEdit = level === 'edit' || level === 'manage';
  const [leads, err, reload, loading] = useLoad(() => api<Lead[]>('/leads'));
  const [tab, setTab] = useState<'open' | 'due' | 'won' | 'lost' | 'all'>('open');
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const [editing, setEditing] = useState<Lead | 'new' | null>(null);
  const [sharing, setSharing] = useState(false);
  const t = today();
  const due = (l: Lead) => !closed(l) && !!l.next_followup && l.next_followup <= t;
  const all = leads ?? [];
  const inTab = (l: Lead) => (tab === 'open' ? !closed(l) : tab === 'due' ? due(l) : tab === 'all' ? true : l.status === tab);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((l) => inTab(l) && (!mine || l.assigned_to === me.id)
    && words.every((w) => [l.name, l.contact_person, l.city, l.service, l.source, l.mobile, l.email, l.assigned_name].some((v) => v?.toLowerCase().includes(w))));
  const openValue = all.filter((l) => !closed(l)).reduce((s, l) => s + (l.value ?? 0), 0);
  const current = editing && editing !== 'new' ? all.find((l) => l.id === editing.id) ?? editing : editing;

  return (
    <>
      <PageHeader title="Leads" subtitle={`Prospective clients, the service they want, and when to follow up.${openValue ? ` Open value ${rupees(openValue)}.` : ''}`}
        actions={<>
          {level === 'manage' && <Button variant="secondary" icon={Share2} onClick={() => setSharing(true)}>Share with staff</Button>}
          {canEdit && <Button icon={Plus} onClick={() => setEditing('new')}>New lead</Button>}
        </>} />
      <Tabs value={tab} onChange={setTab} items={[
        { value: 'open', label: 'Open', count: all.filter((l) => !closed(l)).length },
        { value: 'due', label: 'Follow-up due', count: all.filter(due).length },
        { value: 'won', label: 'Won', count: all.filter((l) => l.status === 'won').length },
        { value: 'lost', label: 'Lost', count: all.filter((l) => l.status === 'lost').length },
        { value: 'all', label: 'All', count: all.length },
      ]} />
      <Card padded={false} actions={<div className="flex flex-wrap items-center gap-3">
        <label className="relative">
          <Search className="size-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, service, city…" className="pl-9 w-64" aria-label="Search leads" />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
          <input type="checkbox" className="size-4 accent-brand-500" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Given to me
        </label>
      </div>}>
        {err ? <div className="p-5"><ErrorText error={err} /></div> : loading && !leads ? <LoadingRows rows={5} /> : !shown.length ? (
          <EmptyState icon={Target} title={all.length ? 'No leads match' : 'No leads yet'}
            action={canEdit && !all.length ? <Button icon={Plus} onClick={() => setEditing('new')}>New lead</Button> : undefined}>
            {all.length ? 'Try another tab or search.' : 'Add a prospective client to keep track of follow-ups.'}
          </EmptyState>
        ) : (
          <Table label="Leads" head={['Lead', 'Service', 'Status', 'Assigned to', 'Started', 'Next follow-up', 'Closing', 'Value']}>
            {shown.map((l) => (
              <tr key={l.id} className="cursor-pointer hover:bg-ink/[0.02]" onClick={() => setEditing(l)}>
                <Td className="font-medium text-ink">
                  <button type="button" className="text-left hover:underline" onClick={(e) => { e.stopPropagation(); setEditing(l); }}>{l.name}</button>
                  <div className="text-xs font-normal text-slate-500">{[l.contact_person, l.mobile, l.city].filter(Boolean).join(' · ')}</div>
                </Td>
                <Td>{l.service}</Td>
                <Td><Badge tone={STATUS[l.status][0]} dot>{STATUS[l.status][1]}</Badge></Td>
                <Td>{l.assigned_name ?? <span className="text-slate-400">Nobody</span>}</Td>
                <Td className="tabular-nums whitespace-nowrap">{fmtDate(l.start_date)}</Td>
                <Td className="tabular-nums whitespace-nowrap">
                  {closed(l) || !l.next_followup ? '—' : <span className={l.next_followup < t ? 'text-red-600 font-semibold' : l.next_followup === t ? 'text-amber-700 font-semibold' : ''}>
                    {fmtDate(l.next_followup)}{l.next_followup < t ? ' · overdue' : l.next_followup === t ? ' · today' : ''}</span>}
                </Td>
                <Td className="tabular-nums whitespace-nowrap">{fmtDate(l.close_date) || '—'}</Td>
                <Td className="tabular-nums whitespace-nowrap text-right">{rupees(l.value)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {current && <LeadModal lead={current === 'new' ? null : current} canEdit={canEdit} canDelete={level === 'manage'}
        onClose={() => setEditing(null)} onSaved={(close) => { reload(); if (close) setEditing(null); }} />}
      {sharing && <ShareLeads onClose={() => setSharing(false)} />}
    </>
  );
}

function LeadModal({ lead, canEdit, canDelete, onClose, onSaved }:
  { lead: Lead | null; canEdit: boolean; canDelete: boolean; onClose: () => void; onSaved: (close: boolean) => void }) {
  const me = useUser();
  const toast = useToast();
  const confirm = useConfirm();
  const [staff] = useLoad(() => api<StaffUser[]>('/users'));
  const [access] = useLoad(() => (canDelete ? api<{ id: string; access: string | null }[]>('/leads/access') : Promise.resolve(null)));
  const [types] = useLoad(() => api<{ id: string; name: string }[]>('/work-types').catch(() => []));
  const [f, setF] = useState({
    name: lead?.name ?? '', contact_person: lead?.contact_person ?? '', mobile: lead?.mobile ?? '', email: lead?.email ?? '', city: lead?.city ?? '',
    service: lead?.service ?? '', source: lead?.source ?? '', status: lead?.status ?? 'new', value: lead?.value?.toString() ?? '',
    assigned_to: lead?.assigned_to ?? '', start_date: lead?.start_date ?? today(), next_followup: lead?.next_followup ?? '',
    close_date: lead?.close_date ?? '', notes: lead?.notes ?? '',
  });
  const [note, setNote] = useState({ note: '', next_followup: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  // Leads go to directors, managers, and employees the leads are shared with for editing.
  const editors = new Set((access ?? []).filter((a) => a.access === 'edit').map((a) => a.id));
  const people = (staff ?? []).filter((s) => s.status === 'active' && (s.role !== 'employee' || editors.has(s.id) || s.id === me.id || s.id === lead?.assigned_to));

  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      const body = { ...f, value: f.value === '' ? null : Number(f.value), assigned_to: f.assigned_to || null };
      if (lead) await api(`/leads/${lead.id}`, { method: 'PUT', body }); else await api('/leads', { body });
      toast(lead ? 'Lead saved' : 'Lead added');
      onSaved(true);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const addFollowup = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/leads/${lead!.id}/followups`, { body: note });
      setF({ ...f, next_followup: note.next_followup, status: f.status === 'new' ? 'contacted' : f.status });
      setNote({ note: '', next_followup: '' });
      toast('Follow-up recorded');
      onSaved(false);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete the lead ${lead!.name}?`, body: 'The lead and its follow-up history are removed. This cannot be undone.', confirmLabel: 'Delete lead', danger: true }))) return;
    try { await api(`/leads/${lead!.id}`, { method: 'DELETE' }); toast('Lead deleted'); onSaved(true); }
    catch (e) { toast((e as Error).message, 'error'); }
  };
  const ro = !canEdit;

  return (
    <Modal title={lead ? lead.name : 'New lead'} wide onClose={onClose}
      description={lead ? `Added by ${lead.created_by_name ?? 'someone'} on ${fmtDate(lead.created_at)}.` : 'A prospective client and the service they are interested in.'}
      footer={<>
        {lead && canDelete && <Button variant="secondary" icon={Trash2} onClick={remove} className="mr-auto">Delete</Button>}
        <Button variant="secondary" onClick={onClose}>{ro ? 'Close' : 'Cancel'}</Button>
        {!ro && <Button busy={busy} onClick={save} disabled={!f.name || !f.service || !f.start_date}>{lead ? 'Save' : 'Add lead'}</Button>}
      </>}>
      <div className="space-y-6">
        <fieldset disabled={ro} className="grid sm:grid-cols-3 gap-4">
          <Field label="Lead name"><Input value={f.name} onChange={set('name')} placeholder="e.g. Gupta Exports" /></Field>
          <Field label="Contact person" optional><Input value={f.contact_person} onChange={set('contact_person')} /></Field>
          <Field label="City" optional><Input value={f.city} onChange={set('city')} /></Field>
          <Field label="Mobile" optional><Input value={f.mobile} onChange={set('mobile')} inputMode="tel" /></Field>
          <Field label="Email" optional><Input value={f.email} onChange={set('email')} type="email" /></Field>
          <Field label="Source" optional hint="Referral, website, existing client…"><Input value={f.source} onChange={set('source')} /></Field>
          <Field label="Service">
            <Input value={f.service} onChange={set('service')} list="lead-services" placeholder="e.g. GST, Audit" />
            <datalist id="lead-services">{types?.map((t) => <option key={t.id} value={t.name} />)}</datalist>
          </Field>
          <Field label="Status">
            <Select value={f.status} onChange={set('status')}>{(Object.keys(STATUS) as Status[]).map((k) => <option key={k} value={k}>{STATUS[k][1]}</option>)}</Select>
          </Field>
          <Field label="Expected fee (₹)" optional><Input type="number" min="0" step="100" value={f.value} onChange={set('value')} /></Field>
          <Field label="Assigned to" optional hint={canDelete ? 'Employees appear once the leads are shared with them for editing.' : undefined}>
            <Select value={f.assigned_to} onChange={set('assigned_to')}>
              <option value="">Nobody yet</option>
              {people.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.role}</option>)}
            </Select>
          </Field>
          <Field label="Starting date"><Input type="date" value={f.start_date} onChange={set('start_date')} /></Field>
          <Field label="Next follow-up" optional><Input type="date" value={f.next_followup} onChange={set('next_followup')} /></Field>
          <Field label={closedStatus(f.status) ? 'Closing date' : 'Expected closing'} optional><Input type="date" value={f.close_date} onChange={set('close_date')} /></Field>
          <div className="sm:col-span-3"><Field label="Notes" optional><Textarea value={f.notes} onChange={set('notes')} placeholder="What they need, fees discussed, anything to remember" /></Field></div>
        </fieldset>

        {lead && (
          <section>
            <h3 className="text-[13px] font-semibold uppercase tracking-wide text-slate-500 mb-3">Follow-ups</h3>
            {canEdit && (
              <div className="grid sm:grid-cols-[1fr_auto_auto] gap-3 items-end mb-4">
                <Field label="What happened"><Input value={note.note} onChange={(e) => setNote({ ...note, note: e.target.value })} placeholder="e.g. Called; asked for fee proposal" /></Field>
                <Field label="Follow up again on" optional><Input type="date" value={note.next_followup} onChange={(e) => setNote({ ...note, next_followup: e.target.value })} /></Field>
                <Button variant="secondary" busy={busy} disabled={note.note.trim().length < 2} onClick={addFollowup}>Add follow-up</Button>
              </div>
            )}
            {!lead.followups.length ? <p className="text-sm text-slate-500">No follow-ups recorded yet.</p> : (
              <ol className="space-y-3">
                {lead.followups.map((x, i) => (
                  <li key={i} className="rounded-xl ring-1 ring-ink/[0.07] px-4 py-3">
                    <div className="text-sm text-ink">{x.note}</div>
                    <div className="text-xs text-slate-500 mt-1">{x.by_name ?? 'Someone'} · {fmtDateTime(x.at)}{x.next_followup ? ` · next on ${fmtDate(x.next_followup)}` : ''}</div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}
const closedStatus = (s: string) => s === 'won' || s === 'lost';

/** Directors and managers choose which employees see the leads, and who may also add and update them. */
function ShareLeads({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [rows, err, reload] = useLoad(() => api<{ id: string; name: string; access: 'view' | 'edit' | null }[]>('/leads/access'));
  const change = async (id: string, access: string) => {
    try { await api(`/leads/access/${id}`, { method: 'PUT', body: { access: access || null } }); toast('Access changed'); }
    catch (e) { toast((e as Error).message, 'error'); }
    reload();
  };
  return (
    <Modal title="Share leads with staff" onClose={onClose}
      description="Directors and managers always see and manage leads. Employees see them only when shared here: View lets them read, Edit also lets them add leads, record follow-ups and be given leads."
      footer={<Button onClick={onClose}>Done</Button>}>
      <ErrorText error={err} />
      {!rows ? <LoadingRows rows={3} /> : !rows.length ? <p className="text-sm text-slate-500">There are no active employees.</p> : (
        <ul className="divide-y divide-ink/[0.06]">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-4 py-2.5">
              <span className="text-sm font-medium text-ink">{r.name}</span>
              <div className="w-40 shrink-0">
                <Select value={r.access ?? ''} onChange={(e) => change(r.id, e.target.value)} aria-label={`Leads access for ${r.name}`}>
                  <option value="">No access</option>
                  <option value="view">View</option>
                  <option value="edit">Edit</option>
                </Select>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
