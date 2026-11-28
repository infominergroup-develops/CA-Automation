import { useState } from 'react';
import { CircleHelp, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { api, fmtDate } from '../api';
import { useUser } from '../auth';
import {
  Button, Card, EmptyState, ErrorText, Field, Input, LoadingRows, Modal, PageHeader, Textarea, useAction, useConfirm, useLoad,
} from '../components/ui';

interface Faq { id: string; topic: string; question: string; answer: string; updated_at: string }
type Draft = Pick<Faq, 'topic' | 'question' | 'answer'> & { id?: string };

/** Help for staff who are stuck on a piece of work. Directors post and edit; managers and employees read. */
export function FaqPage() {
  const me = useUser();
  const director = me.role === 'director';
  const [faqs, err, reload, loading] = useLoad(() => api<Faq[]>('/faqs'));
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const confirm = useConfirm();
  const { run } = useAction();

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (faqs ?? []).filter((f) => {
    const text = `${f.topic} ${f.question} ${f.answer}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const topics = [...new Set(shown.map((f) => f.topic))];

  const remove = async (f: Faq) => {
    if (await confirm({ title: 'Remove this question?', body: f.question, confirmLabel: 'Remove', danger: true })) {
      if (await run(() => api(`/faqs/${f.id}`, { method: 'DELETE' }), 'Question removed')) reload();
    }
  };

  return (
    <>
      <PageHeader title="Help & FAQ" subtitle="Answers to common questions about our work and this portal. Search before asking."
        actions={director && <Button icon={Plus} onClick={() => setDraft({ topic: '', question: '', answer: '' })}>Add a question</Button>} />
      <div className="relative max-w-xl mb-5">
        <Search className="size-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, e.g. GSTR-3B late fee" aria-label="Search the FAQ" className="pl-9" />
      </div>
      <ErrorText error={err} />
      {loading && !faqs ? <Card><LoadingRows /></Card> : !shown.length ? (
        <Card>
          <EmptyState icon={CircleHelp} title={faqs?.length ? 'Nothing matches your search' : 'No questions yet'}>
            {faqs?.length ? 'Try other words, or ask your manager.' : director ? 'Add the first question your team often asks.' : 'Your director has not posted any yet.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-5">
          {topics.map((t) => (
            <Card key={t || '-'} title={t || 'General'} padded={false}>
              <ul className="divide-y divide-line">
                {shown.filter((f) => f.topic === t).map((f) => (
                  <li key={f.id}>
                    <details open={words.length > 0} className="group px-5 py-3">
                      <summary className="cursor-pointer font-semibold text-ink list-none flex items-start gap-2">
                        <span className="text-slate-400 group-open:rotate-90 transition-transform" aria-hidden>›</span>
                        <span className="flex-1">{f.question}</span>
                      </summary>
                      <p className="mt-2 ml-4 text-sm text-slate-700 whitespace-pre-wrap break-words">{f.answer}</p>
                      <div className="mt-2 ml-4 flex items-center gap-2 text-xs text-slate-500">
                        <span>Updated {fmtDate(f.updated_at)}</span>
                        {director && <>
                          <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setDraft(f)}>Edit</Button>
                          <Button size="sm" variant="ghost" icon={Trash2} onClick={() => remove(f)}>Remove</Button>
                        </>}
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      {draft && <FaqForm draft={draft} topics={[...new Set((faqs ?? []).map((f) => f.topic).filter(Boolean))]}
        onClose={() => setDraft(null)} onSaved={() => { setDraft(null); reload(); }} />}
    </>
  );
}

function FaqForm({ draft, topics, onClose, onSaved }: { draft: Draft; topics: string[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(draft);
  const { busy, run } = useAction();
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ok = f.question.trim().length >= 5 && f.answer.trim().length >= 2;
  const body = { topic: f.topic, question: f.question, answer: f.answer };
  const save = () => run(() => (f.id ? api(`/faqs/${f.id}`, { method: 'PUT', body }) : api('/faqs', { body })), f.id ? 'Question saved' : 'Question added')
    .then((done) => { if (done) onSaved(); });
  return (
    <Modal title={f.id ? 'Edit question' : 'Add a question'} onClose={onClose} wide
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!ok} onClick={save}>{f.id ? 'Save' : 'Add'}</Button></>}>
      <div className="space-y-4">
        <Field label="Topic" optional hint="Groups questions, e.g. GST, Income tax, Audit, Portal.">
          <Input value={f.topic} onChange={set('topic')} maxLength={60} list="faq-topics" />
          <datalist id="faq-topics">{topics.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
        <Field label="Question">
          <Input value={f.question} onChange={set('question')} maxLength={300} placeholder="e.g. How do I file a nil GSTR-3B?" />
        </Field>
        <Field label="Answer" hint="Plain text. Write the steps one per line.">
          <Textarea value={f.answer} onChange={set('answer')} maxLength={10000} rows={10} />
        </Field>
      </div>
    </Modal>
  );
}
