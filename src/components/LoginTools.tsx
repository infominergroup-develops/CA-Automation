import { useState } from 'react';
import { api } from '../api';
import { Button, ErrorText, Field, Input, Modal, Select, useConfirm, useLoad, useToast } from './ui';

export interface Login { id: string; name: string; email: string | null; mobile: string | null; username: string | null; status: string }

/** Corrects a login's name, email, mobile or username. Only what changed is sent; a new username signs them out. */
export function EditLogin({ login, onClose, onDone }: { login: Login; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: login.name, email: login.email ?? '', mobile: login.mobile ?? '', username: login.username ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const toast = useToast();
  const was = { name: login.name, email: login.email ?? '', mobile: login.mobile ?? '', username: login.username ?? '' };
  const changed = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]).filter(([k, v]) => v && v !== was[k as keyof typeof was]));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/users/${login.id}`, { method: 'PATCH', body: changed });
      toast(changed.username ? `Saved. ${login.name} now signs in with ${changed.username}.` : 'Saved');
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Edit ${login.name}`} description="The change is recorded in the audit trail." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!Object.keys(changed).length} onClick={save}>Save</Button></>}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Name"><Input value={f.name} onChange={set('name')} maxLength={120} /></Field>
        <Field label="Username" hint={changed.username ? 'They are signed out and sign in again with this.' : 'What they sign in with.'}>
          <Input value={f.username} onChange={set('username')} maxLength={40} autoComplete="off" className="font-mono" />
        </Field>
        <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Mobile"><Input value={f.mobile} onChange={set('mobile')} inputMode="tel" maxLength={14} /></Field>
      </div>
      <ErrorText error={err} />
    </Modal>
  );
}

/** Sets or resets someone else's password (directors: anyone; managers: their clients). They are signed out everywhere. */
export function SetPassword({ who, onClose }: { who: { id: string; name: string }; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await api(`/users/${who.id}/password`, { body: { password } }); toast(`New password set for ${who.name}.`); onClose(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Set password for ${who.name}`} description="Share it with them privately. They are signed out of every device and sign in with the new password." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={save} disabled={!password}>Set password</Button></>}>
      <div className="space-y-4">
        <Field label="New password" hint="At least 12 characters, letters and numbers"><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <ErrorText error={err} />
      </div>
    </Modal>
  );
}

/** Turns a login off (signed out at once) or back on, after asking. */
export function useToggleLogin(onDone: () => void) {
  const confirm = useConfirm();
  const toast = useToast();
  return async (l: Login) => {
    const off = l.status === 'active';
    const ok = await confirm({
      title: `${off ? 'Disable' : 'Enable'} ${l.name}?`, danger: off, confirmLabel: off ? 'Disable login' : 'Enable login',
      body: off ? 'They are signed out everywhere at once and cannot sign in until enabled again. Their history stays in the audit trail.' : 'They will be able to sign in again.',
    });
    if (!ok) return;
    try { await api(`/users/${l.id}/status`, { method: 'PATCH', body: { status: off ? 'disabled' : 'active' } }); toast(`${l.name} ${off ? 'disabled' : 'enabled'}`); onDone(); }
    catch (e) { toast((e as Error).message, 'error'); }
  };
}

/** Gives a client login made under another client group access to this group too. */
export function GiveGroupAccess({ groupId, already, onClose, onDone }: { groupId: string; already: string[]; onClose: () => void; onDone: () => void }) {
  const [logins, loadErr] = useLoad(() => api<(Login & { groups: string[] })[]>('/client-logins'));
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>();
  const toast = useToast();
  const choices = logins?.filter((l) => !already.includes(l.id)) ?? [];
  const save = async () => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/clients/${groupId}/users/${pick}/access`, { method: 'PUT', body: { on: true } });
      toast(`${choices.find((c) => c.id === pick)?.name} can now open this client group too`);
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Give an existing login access" description="For someone who already signs in for another client group, such as an owner of several groups. They keep their own group and username." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!pick} onClick={save}>Give access</Button></>}>
      <Field label="Client login">
        <Select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Choose a login</option>
          {choices.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.username} · {l.groups.join(', ')}</option>)}
        </Select>
      </Field>
      <ErrorText error={loadErr || err} />
    </Modal>
  );
}
