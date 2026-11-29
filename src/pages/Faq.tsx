import { useState } from 'react';
import { CircleHelp, Download, FileText, Paperclip, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { api, fmtDate, fmtSize } from '../api';
import { useUser } from '../auth';
import {
  Button, Card, EmptyState, ErrorText, Field, Input, LoadingRows, Modal, PageHeader, Textarea, useAction, useConfirm, useLoad,
} from '../components/ui';

interface FaqFile { id: string; name: string; type: string; size: number }
interface Faq { id: string; topic: string; question: string; answer: string; updated_at: string; files: FaqFile[] }
type Draft = Pick<Faq, 'topic' | 'question' | 'answer'> & { id?: string; files?: FaqFile[] };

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
                      {!!f.files?.length && <div className="mt-3 ml-4 space-y-3">{f.files.map((a) => <Attachment key={a.id} faqId={f.id} file={a} />)}</div>}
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
        onClose={() => { setDraft(null); reload(); }} onSaved={() => { setDraft(null); reload(); }} />}
    </>
  );
}

const fileUrl = (faqId: string, f: FaqFile) => `/api/faqs/${faqId}/files/${f.id}`;

/** Videos play here, in the page; pictures show here; PDFs open in a new tab; other files download. */
function Attachment({ faqId, file }: { faqId: string; file: FaqFile }) {
  const url = fileUrl(faqId, file);
  if (file.type.startsWith('video/')) {
    return (
      <figure className="max-w-3xl">
        <video controls preload="metadata" controlsList="nodownload" disablePictureInPicture onContextMenu={(e) => e.preventDefault()}
          src={url} className="w-full rounded-lg bg-black aspect-video" aria-label={file.name} />
        <figcaption className="mt-1 text-xs text-slate-500">{file.name}</figcaption>
      </figure>
    );
  }
  if (/^image\/(jpeg|png|webp)$/.test(file.type)) {
    return <figure className="max-w-3xl"><img src={url} alt={file.name} className="max-h-96 rounded-lg ring-1 ring-ink/10" /><figcaption className="mt-1 text-xs text-slate-500">{file.name}</figcaption></figure>;
  }
  const pdf = file.type === 'application/pdf';
  return (
    <a href={url} {...(pdf ? { target: '_blank', rel: 'noopener' } : { download: file.name })}
      className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-ink ring-1 ring-ink/15 hover:bg-slate-50">
      {pdf ? <FileText className="size-4 text-brand-700" aria-hidden /> : <Download className="size-4 text-brand-700" aria-hidden />}
      <span className="break-all">{file.name}</span><span className="font-normal text-slate-500">{fmtSize(file.size)}</span>
    </a>
  );
}

function FaqForm({ draft, topics, onClose, onSaved }: { draft: Draft; topics: string[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(draft);
  const [kept, setKept] = useState(draft.files ?? []);
  const [picked, setPicked] = useState<File[]>([]);
  const { busy, run } = useAction();
  const confirm = useConfirm();
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ok = f.question.trim().length >= 5 && f.answer.trim().length >= 2;
  const body = { topic: f.topic, question: f.question, answer: f.answer };
  // The text first, then any new files (a long video can take a while, so the text is never lost to it).
  const save = () => run(async () => {
    const id = f.id ?? (await api<{ id: string }>('/faqs', { body })).id;
    if (f.id) await api(`/faqs/${id}`, { method: 'PUT', body });
    else setF({ ...f, id }); // saved: trying again only retries the files
    if (picked.length) {
      const form = new FormData();
      picked.forEach((p) => form.append('files', p));
      await api(`/faqs/${id}/files`, { body: form });
      setPicked([]);
    }
  }, f.id ? 'Question saved' : 'Question added').then((done) => { if (done) onSaved(); });
  const removeFile = async (a: FaqFile) => {
    if (await confirm({ title: `Remove ${a.name}?`, body: 'It is removed from this question for everyone.', confirmLabel: 'Remove', danger: true })) {
      if (await run(() => api(`/faqs/${f.id}/files/${a.id}`, { method: 'DELETE' }), 'File removed')) setKept(kept.filter((k) => k.id !== a.id));
    }
  };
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
        <Field label="Documents and videos" optional hint="Videos play inside the FAQ; PDFs and pictures open there too. Do not attach client files here.">
          <div className="space-y-2">
            {kept.map((a) => (
              <div key={a.id} className="flex items-center gap-2 text-sm">
                <Paperclip className="size-4 text-slate-400" aria-hidden /><span className="flex-1 break-all">{a.name}</span>
                <span className="text-xs text-slate-500">{fmtSize(a.size)}</span>
                <Button size="sm" variant="ghost" icon={Trash2} onClick={() => removeFile(a)}>Remove</Button>
              </div>
            ))}
            {picked.map((p, i) => (
              <div key={`${p.name}${i}`} className="flex items-center gap-2 text-sm">
                <Paperclip className="size-4 text-brand-700" aria-hidden /><span className="flex-1 break-all">{p.name}</span>
                <span className="text-xs text-slate-500">{fmtSize(p.size)} · to upload</span>
                <Button size="sm" variant="ghost" icon={X} onClick={() => setPicked(picked.filter((_, j) => j !== i))}>Remove</Button>
              </div>
            ))}
            <Input type="file" multiple aria-label="Add documents or videos" onChange={(e) => { setPicked([...picked, ...Array.from(e.target.files ?? [])].slice(0, 10)); e.target.value = ''; }} />
          </div>
        </Field>
        {busy && !!picked.length && <p className="text-sm text-slate-500">Uploading… a long video can take a few minutes. Keep this window open.</p>}
      </div>
    </Modal>
  );
}
