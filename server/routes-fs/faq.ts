import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { cleanName, detectFileType, zText } from '../shared.ts';
import { db } from '../firestore/client.ts';
import { HttpError, auditReq, h, parse, requireRole } from '../firestore/http.ts';
import { FieldValue, newId, now, query } from '../firestore/store.ts';
import { blobs } from '../firestore/storage.ts';
import { C, type FaqDoc, type FaqFile } from '../firestore/types.ts';

/** Help & FAQ: directors post questions, answers, documents and videos; all staff read them. Clients never see it. */
export const faqRouter = Router();
const director = requireRole('director');
const staff = requireRole('director', 'manager', 'employee');

// Like client uploads: each file goes to a temporary file first, so a long video never sits in memory.
const upload = multer({ dest: path.join(os.tmpdir(), 'portal-uploads'), limits: { files: 10, fields: 5 } });

const faqBody = z.object({ topic: zText(60).default(''), question: zText(300).min(5, 'Write the question in at least 5 letters.'), answer: zText(10000).min(2, 'Write an answer.') });
/** Where a file's bytes are is not anyone's business but the server's. */
const shown = (f: FaqDoc) => ({ ...f, files: (f.files ?? []).map(({ key: _key, ...rest }) => rest) });
const faqRef = (id: string) => db.collection(C.faqs).doc(id);
async function getFaq(id: string) {
  const faq = (await faqRef(id).get()).data() as FaqDoc | undefined;
  if (!faq) throw new HttpError(404, 'Not found.');
  return faq;
}

faqRouter.get('/faqs', staff, h(async (_req, res) => {
  res.json((await query<FaqDoc>(C.faqs)).sort((a, b) => a.topic.localeCompare(b.topic) || a.question.localeCompare(b.question)).map(shown));
}));

faqRouter.post('/faqs', director, h(async (req, res) => {
  const b = parse(faqBody, req.body);
  const at = now();
  const doc: FaqDoc = { id: newId(), ...b, created_by: req.user!.id, created_at: at, updated_by: req.user!.id, updated_at: at, files: [] };
  await faqRef(doc.id).set(doc);
  await auditReq(req, { action: 'faq.added', objectType: 'faq', objectId: doc.id, details: { question: b.question } });
  res.status(201).json(shown(doc));
}));

faqRouter.put('/faqs/:id', director, h(async (req, res) => {
  const b = parse(faqBody, req.body);
  const faq = await getFaq(String(req.params.id));
  await faqRef(faq.id).update({ ...b, updated_by: req.user!.id, updated_at: now() });
  await auditReq(req, { action: 'faq.changed', objectType: 'faq', objectId: faq.id, details: { question: b.question } });
  res.json({ ok: true });
}));

faqRouter.delete('/faqs/:id', director, h(async (req, res) => {
  const faq = await getFaq(String(req.params.id));
  await faqRef(faq.id).delete();
  await Promise.all((faq.files ?? []).map((f) => blobs.delete(f.key).catch(() => {})));
  await auditReq(req, { action: 'faq.removed', objectType: 'faq', objectId: faq.id, details: { question: faq.question, files: faq.files?.length ?? 0 } });
  res.json({ ok: true });
}));

/** Attaches documents or videos to a question. Programs and scripts are refused, as for client uploads. */
faqRouter.post('/faqs/:id/files', director, upload.array('files', 10), h(async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const added: FaqFile[] = [];
  try {
    const faq = await getFaq(String(req.params.id));
    if (!files.length) throw new HttpError(400, 'Choose at least one file.');
    const checked = await Promise.all(files.map(async (f) => {
      const name = cleanName(f.originalname);
      const type = await detectFileType(f.path, name);
      if (!type) throw new HttpError(415, `"${name}" cannot be attached: programs and scripts are not allowed, and a file must really be the type its name says.`);
      return { f, name, type };
    }));
    for (const { f, name, type } of checked) {
      const id = newId(), key = `_help/faq/${faq.id}/${id}`;
      await blobs.putStream(key, [fs.createReadStream(f.path)]);
      added.push({ id, name, type, size: f.size, key, added_at: now() });
    }
    await faqRef(faq.id).update({ files: FieldValue.arrayUnion(...added), updated_by: req.user!.id, updated_at: now() });
    await auditReq(req, { action: 'faq.files_added', objectType: 'faq', objectId: faq.id, details: { files: added.map((f) => ({ name: f.name, size: f.size })) } });
    res.status(201).json(added.map(({ key: _key, ...rest }) => rest));
  } catch (e) {
    await Promise.all(added.map((f) => blobs.delete(f.key).catch(() => {}))); // nothing half-attached
    throw e;
  } finally {
    await Promise.all(files.map((f) => fs.promises.rm(f.path, { force: true })));
  }
}));

faqRouter.delete('/faqs/:id/files/:fileId', director, h(async (req, res) => {
  const faq = await getFaq(String(req.params.id));
  const file = faq.files?.find((f) => f.id === req.params.fileId);
  if (!file) throw new HttpError(404, 'Not found.');
  await faqRef(faq.id).update({ files: FieldValue.arrayRemove(file), updated_by: req.user!.id, updated_at: now() });
  await blobs.delete(file.key).catch(() => {});
  await auditReq(req, { action: 'faq.file_removed', objectType: 'faq', objectId: faq.id, details: { name: file.name } });
  res.json({ ok: true });
}));

/** "bytes=a-b", "bytes=a-" or "bytes=-n" for a file of `size` bytes; null = send it all; 'bad' = past the end. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | null | 'bad' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null; // no range, or several: the whole file
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start >= size || start > end ? 'bad' : { start, end };
}

/**
 * Plays or opens an attachment in the page: videos, pictures and PDFs inline (videos in pieces, so they can be skipped
 * through); anything else as a download.
 */
faqRouter.get('/faqs/:id/files/:fileId', staff, h(async (req, res) => {
  const faq = await getFaq(String(req.params.id));
  const file = faq.files?.find((f) => f.id === req.params.fileId);
  if (!file) throw new HttpError(404, 'Not found.');
  const range = byteRange(req.headers.range, file.size);
  res.setHeader('Accept-Ranges', 'bytes');
  if (range === 'bad') {
    res.setHeader('Content-Range', `bytes */${file.size}`);
    return void res.status(416).end();
  }
  const inline = /^(video|image|audio)\//.test(file.type) || file.type === 'application/pdf';
  res.setHeader('Content-Type', file.type);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
  }
  res.setHeader('Content-Length', range ? range.end - range.start + 1 : file.size);
  await pipeline(blobs.getStream(file.key, range ?? undefined), res).catch(() => res.destroy()); // the viewer skipped ahead or left
}));
