import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.ts';
import { cleanName, detectFileType, zFy, zText } from '../shared.ts';
import { assertCompany, canViewDocument, inScope, userNames } from '../firestore/authz.ts';
import {
  IntegrityError, cleanSubfolder, createDocument, folderPath, docFolder, moveDocument, getDocumentMeta, renameDocument, segment, listCategories, listDocuments, reviewDocument, sendDocument, softDeleteDocument, streamDocument,
} from '../firestore/documents.ts';
import { ZipWriter } from '../zip.ts';
import { HttpError, auditReq, can, h, noRight, parse, requireAuth, requireRight } from '../firestore/http.ts';

export const documentsRouter = Router();

// No size limit: each file goes to a temporary file on disk, then to the bucket piece by piece, so memory stays flat.
const upload = multer({
  dest: path.join(os.tmpdir(), 'portal-uploads'),
  limits: { files: 20, fields: 10 },
});

const zCategory = z.string().trim().min(1).max(80);

documentsRouter.get('/companies/:companyId/documents', requireRight('view'), h(async (req, res) => {
  const companyId = String(req.params.companyId);
  await assertCompany(req.user!, companyId);
  const q = parse(z.object({ category_id: zCategory.optional(), fy: zFy.optional() }), req.query);
  const [docs, cats, users] = await Promise.all([listDocuments(companyId, { categoryId: q.category_id, fy: q.fy }), listCategories(), userNames()]);
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  // shortcut: the whole client at once, so the page can show folders; load per year past a few thousand files.
  let rows = docs.slice(0, 5000).map((d) => ({
    id: d.id, category_id: d.category_id, category: catName.get(d.category_id) ?? d.category_id, fy: d.fy, month: d.month, subfolder: d.subfolder ?? null,
    path: folderPath(d, (id) => catName.get(id) ?? id), // the folders the file sits in, below its year
    original_name: d.original_name, mime: d.mime, size: d.size, sha256: d.sha256, review_status: d.review_status,
    review_note: d.review_note, created_at: d.created_at, uploaded_by: d.uploaded_by,
    uploaded_by_name: users.get(d.uploaded_by)?.name ?? '', uploaded_by_role: users.get(d.uploaded_by)?.role ?? '',
  }));
  if (req.user!.role === 'client') {
    // Staff names stay internal.
    return res.json(rows.map(({ uploaded_by_name, uploaded_by, uploaded_by_role, ...r }) => ({
      ...r, uploaded_by_name: uploaded_by_role === 'client' ? uploaded_by_name : 'Infominer team', mine: uploaded_by === req.user!.id,
    })));
  }
  res.json(rows);
}));

/** The document type for a file, or none (straight in the year). A month needs a document type. */
async function placeCategory(id: string, month?: number | null) {
  if (!id) {
    if (month) throw new HttpError(400, 'Choose a document type for a month.');
    return undefined;
  }
  const category = (await listCategories()).find((c) => c.id === id);
  if (!category) throw new HttpError(400, 'Unknown folder.');
  return category;
}

documentsRouter.post('/companies/:companyId/documents', requireAuth, upload.array('files', 20), h(async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    await saveUploads(req, res, files);
  } finally {
    await Promise.all(files.map((f) => fs.rm(f.path, { force: true }))); // the temporary copies, whatever happened
  }
}));

async function saveUploads(req: Request, res: Response, files: Express.Multer.File[]) {
  const companyId = String(req.params.companyId);
  const company = await assertCompany(req.user!, companyId);
  const b = parse(z.object({
    category_id: z.string().trim().max(80).default(''), // '' = straight in the year
    fy: zFy,
    month: z.coerce.number().int().min(1).max(12).optional().or(z.literal('').transform(() => undefined)),
    subfolder: z.string().max(1000).default('').transform(cleanSubfolder),
  }), req.body);
  const category = await placeCategory(b.category_id, b.month);
  const folder = docFolder(company.legal_name, b.fy, category?.name ?? '', b.month, b.subfolder);
  if (!files.length) throw new HttpError(400, 'Choose at least one file.');

  // Check every file before storing any.
  const prepared = await Promise.all(files.map(async (f) => {
    const name = cleanName(f.originalname);
    const mime = await detectFileType(f.path, name);
    if (!mime) throw new HttpError(415, `"${name}" cannot be uploaded: programs and scripts are not allowed, and a file must really be the type its name says.`);
    return { f, name, mime };
  }));

  const saved = [];
  for (const p of prepared) {
    const d = await createDocument({ companyId, categoryId: b.category_id, fy: b.fy, month: b.month ?? null, name: p.name, mime: p.mime, bytes: p.f.path,
      uploadedBy: req.user!.id, folder, subfolder: b.subfolder, accepted: req.user!.role !== 'client' });
    await auditReq(req, { action: 'document.uploaded', objectType: 'document', objectId: d.id, companyId,
      details: { name: p.name, size: p.f.size, sha256: d.sha256, category_id: b.category_id, fy: b.fy, duplicateOf: d.duplicateOf?.id } });
    saved.push({ id: d.id, name: p.name, sha256: d.sha256, duplicateOf: d.duplicateOf ? { id: d.duplicateOf.id, uploadedAt: d.duplicateOf.created_at } : null });
  }
  res.status(201).json(saved);
}

documentsRouter.get('/documents/:id/download', requireAuth, h(async (req, res) => {
  const doc = await getDocumentMeta(String(req.params.id));
  if (!doc || !(await canViewDocument(req.user!, doc))) throw new HttpError(404, 'Not found.');
  // ?view=1: opened in the portal's viewer rather than saved; recorded as a view.
  const view = req.query.view === '1';
  if (!can(req.user!, view ? 'view' : 'download')) throw noRight(view ? 'view' : 'download');
  // Recorded before sending, as a large file takes a while; a failed check is recorded too.
  await auditReq(req, { action: view ? 'document.viewed' : 'document.downloaded', objectType: 'document', objectId: doc.id, companyId: doc.company_id });
  const headers = {
    'Content-Type': doc.mime, 'Content-Length': String(doc.size), 'Cache-Control': 'no-store', 'X-Document-SHA256': doc.sha256,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.original_name)}`, // never rendered by visiting the URL
  };
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  try {
    // Authenticity check inside: the decrypted bytes must match the hash recorded at upload.
    await sendDocument(doc, res);
  } catch (e) {
    if (!(e instanceof IntegrityError)) return; // the browser went away mid-download
    await auditReq(req, { action: 'document.integrity_failure', objectType: 'document', objectId: doc.id, companyId: doc.company_id });
    if (res.headersSent) return void res.destroy(); // part sent: cut it off, so the file never arrives complete
    for (const k of Object.keys(headers)) res.removeHeader(k);
    throw new HttpError(409, 'This file failed its integrity check and was not served. The incident has been logged.');
  }
}));

documentsRouter.patch('/documents/:id/review', requireRight('edit'), h(async (req, res) => {
  const b = parse(z.object({
    status: z.enum(['pending', 'accepted', 'reupload', 'not_needed']),
    note: zText(500).optional(),
  }), req.body);
  const doc = await getDocumentMeta(String(req.params.id));
  if (!doc || !(await inScope(req.user!, doc.company_id))) throw new HttpError(404, 'Not found.');
  if (b.status === 'reupload' && !b.note) throw new HttpError(400, 'Tell the client why it needs re-uploading.');
  await reviewDocument(doc.id, b.status, b.note ?? null, req.user!.id);
  await auditReq(req, { action: 'document.reviewed', objectType: 'document', objectId: doc.id, companyId: doc.company_id, details: b });
  res.json({ ok: true });
}));

/** Staff with the move right (directors and managers by default) move a file to another year, folder or month; its inner folders go with it unless changed. */
documentsRouter.post('/documents/:id/move', requireRight('move'), h(async (req, res) => {
  const b = parse(z.object({
    category_id: z.string().trim().max(80).nullable().transform((c) => c ?? ''), // '' or null = straight in the year
    fy: zFy,
    month: z.number().int().min(1).max(12).nullable(),
    subfolder: z.string().max(1000).optional().transform((s) => (s === undefined ? undefined : cleanSubfolder(s))),
  }), req.body);
  const doc = await getDocumentMeta(String(req.params.id));
  if (!doc || !(await inScope(req.user!, doc.company_id))) throw new HttpError(404, 'Not found.');
  const company = await assertCompany(req.user!, doc.company_id);
  const category = await placeCategory(b.category_id, b.month);
  const subfolder = b.subfolder ?? doc.subfolder ?? '';
  const categoryId = category?.id ?? '';
  await moveDocument(doc, { fy: b.fy, categoryId, month: category ? b.month : null, subfolder, folder: docFolder(company.legal_name, b.fy, category?.name ?? '', b.month, subfolder) });
  await auditReq(req, { action: 'document.moved', objectType: 'document', objectId: doc.id, companyId: doc.company_id,
    details: { from: { fy: doc.fy, category_id: doc.category_id, month: doc.month, subfolder: doc.subfolder ?? '' }, to: { fy: b.fy, category_id: categoryId, month: b.month, subfolder } } });
  res.json({ ok: true });
}));

/** Renames a file. Its type stays: the extension is always the original one, so a rename can never turn a PDF into a program. */
documentsRouter.patch('/documents/:id/name', requireRight('renameFile'), h(async (req, res) => {
  const { name } = parse(z.object({ name: zText(180).min(1) }), req.body);
  const doc = await getDocumentMeta(String(req.params.id));
  if (!doc || !(await inScope(req.user!, doc.company_id))) throw new HttpError(404, 'Not found.');
  await assertCompany(req.user!, doc.company_id);
  const ext = /\.[^./\\]{1,10}$/.exec(doc.original_name)?.[0] ?? '';
  const base = (ext && name.toLowerCase().endsWith(ext.toLowerCase()) ? name.slice(0, -ext.length) : name)
    .replace(/[\u0000-\u001f\u007f"\\/<>:|?*]/g, '_').trim();
  if (!base) throw new HttpError(400, 'Enter a name.');
  const to = (base + ext).slice(0, 180);
  await renameDocument(doc.id, to);
  await auditReq(req, { action: 'document.renamed', objectType: 'document', objectId: doc.id, companyId: doc.company_id, details: { from: doc.original_name, to } });
  res.json({ ok: true, name: to });
}));

/**
 * Soft delete, for people with the delete right: staff any file they can see (only directors by default); clients
 * only their own uploads within 24 hours. The encrypted file is kept for retention.
 */
documentsRouter.delete('/documents/:id', requireRight('delete'), h(async (req, res) => {
  const doc = await getDocumentMeta(String(req.params.id));
  if (!doc || !(await inScope(req.user!, doc.company_id))) throw new HttpError(404, 'Not found.');
  const u = req.user!;
  const clientOwn = doc.uploaded_by === u.id && Date.parse(doc.created_at) > Date.now() - 24 * 3600e3;
  if (u.role === 'client' && !clientOwn) throw noRight('delete');
  await softDeleteDocument(doc.id, u.id);
  await auditReq(req, { action: 'document.deleted', objectType: 'document', objectId: doc.id, companyId: doc.company_id });
  res.json({ ok: true });
}));

/**
 * Deletes a folder (any depth below a year, or a whole year) with every file in it. Soft delete, like single files: the
 * encrypted files are kept for retention. Needs the "delete folders" right.
 */
/** The files in a folder of a year (or the whole year), at any depth, by the same folder paths the file manager shows. */
async function filesInFolder(companyId: string, fy: string, folder: string) {
  const path = folder.split('/').filter(Boolean).join('/');
  const name = new Map((await listCategories()).map((c) => [c.id, c.name]));
  const inside = (await listDocuments(companyId)).map((d) => ({ d, p: folderPath(d, (id) => name.get(id) ?? id) }))
    .filter(({ d, p }) => d.fy === fy && (!path || p === path || p.startsWith(`${path}/`)));
  return { path, inside };
}

/** Saves a whole folder (or year) as one .zip, its inner folders kept. Streamed, so any size works. */
documentsRouter.get('/companies/:companyId/folders/download', requireRight('downloadFolder'), h(async (req, res) => {
  const companyId = String(req.params.companyId);
  const company = await assertCompany(req.user!, companyId);
  const q = parse(z.object({ fy: zFy, path: z.string().max(2000).default('') }), req.query);
  const { path, inside } = await filesInFolder(companyId, q.fy, q.path);
  if (!inside.length) throw new HttpError(404, 'This folder has no files.');
  await auditReq(req, { action: 'folder.downloaded', objectType: 'folder', companyId,
    details: { fy: q.fy, path, files: inside.length, document_ids: inside.map(({ d }) => d.id) } });
  const zipName = `${company.legal_name} FY ${q.fy}${path ? ` ${path.split('/').pop()}` : ''}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);
  res.setHeader('Cache-Control', 'no-store');
  const stop = new AbortController();
  res.once('close', () => stop.abort());
  const zip = new ZipWriter(res);
  const used = new Set<string>();
  for (const { d, p } of inside) {
    const doc = await getDocumentMeta(d.id);
    if (!doc) continue;
    // Inside the zip: the folders below the one downloaded, then the file's own name (numbered if it repeats).
    const dir = (path ? p.slice(path.length) : p).split('/').filter(Boolean).join('/');
    let entry = dir ? `${dir}/${doc.original_name}` : doc.original_name;
    for (let n = 2; used.has(entry.toLowerCase()); n++) entry = (dir ? `${dir}/` : '') + doc.original_name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
    used.add(entry.toLowerCase());
    try {
      await zip.add(entry, doc.size, new Date(doc.created_at), (sink) => streamDocument(doc, sink.write, stop.signal));
    } catch (e) {
      if (stop.signal.aborted) return; // the browser went away
      if (e instanceof IntegrityError) await auditReq(req, { action: 'document.integrity_failure', objectType: 'document', objectId: doc.id, companyId });
      else console.error(`[${new Date().toISOString()}] folder download`, e);
      return void res.destroy(); // cut off: an unfinished zip never opens as if it were whole
    }
  }
  await zip.finish();
}));

/**
 * Moves every file of a folder to `toPath` in `toFy`, keeping the folders inside it. Afterwards they are plain folders
 * (no document type or month), as when files are moved one by one. A few at a time: each is a copy inside the bucket.
 */
async function relocate(companyName: string, inside: { d: { id: string }; p: string }[], from: string, toFy: string, toPath: string) {
  const list = [...inside];
  while (list.length) {
    await Promise.all(list.splice(0, 8).map(async ({ d, p }) => {
      const doc = await getDocumentMeta(d.id);
      if (!doc) return;
      const subfolder = cleanSubfolder([toPath, p.slice(from.length)].join('/'));
      await moveDocument(doc, { fy: toFy, categoryId: '', month: null, subfolder, folder: docFolder(companyName, toFy, '', null, subfolder) });
    }));
  }
}

const zFolder = z.object({ fy: zFy, path: z.string().max(2000).transform((p) => p.split('/').filter(Boolean).join('/')) });

/** Renames a folder (not a year). A folder already called that, next to it, is refused rather than merged. */
documentsRouter.post('/companies/:companyId/folders/rename', requireRight('renameFolder'), h(async (req, res) => {
  const companyId = String(req.params.companyId);
  const company = await assertCompany(req.user!, companyId);
  const b = parse(zFolder.extend({ name: zText(40).min(1) }), req.body);
  if (!b.path) throw new HttpError(400, 'A year cannot be renamed.');
  const name = segment(b.name);
  const parent = b.path.split('/').slice(0, -1).join('/');
  const to = [parent, name].filter(Boolean).join('/');
  const { inside } = await filesInFolder(companyId, b.fy, b.path);
  if (!inside.length) throw new HttpError(404, 'This folder has no files.');
  if (to !== b.path) {
    const { inside: there } = await filesInFolder(companyId, b.fy, to);
    if (there.some(({ d }) => !inside.some((i) => i.d.id === d.id))) throw new HttpError(409, `There is already a folder called ${name} here.`);
  }
  await relocate(company.legal_name, inside, b.path, b.fy, to);
  await auditReq(req, { action: 'folder.renamed', objectType: 'folder', companyId,
    details: { fy: b.fy, from: b.path, to, files: inside.length, document_ids: inside.map(({ d }) => d.id) } });
  res.json({ ok: true, path: to });
}));

/** Moves a folder, with everything in it, into another folder or year. Files join any folder of the same name already there. */
documentsRouter.post('/companies/:companyId/folders/move', requireRight('moveFolder'), h(async (req, res) => {
  const companyId = String(req.params.companyId);
  const company = await assertCompany(req.user!, companyId);
  const b = parse(zFolder.extend({ to_fy: zFy, to_path: z.string().max(2000).default('').transform((p) => p.split('/').filter(Boolean).join('/')) }), req.body);
  if (!b.path) throw new HttpError(400, 'Choose a folder to move; a whole year cannot be moved.');
  if (b.to_fy === b.fy && (b.to_path === b.path || b.to_path.startsWith(`${b.path}/`))) throw new HttpError(400, 'A folder cannot be moved into itself.');
  const { inside } = await filesInFolder(companyId, b.fy, b.path);
  if (!inside.length) throw new HttpError(404, 'This folder has no files.');
  const to = [b.to_path, b.path.split('/').pop()].filter(Boolean).join('/');
  await relocate(company.legal_name, inside, b.path, b.to_fy, to);
  await auditReq(req, { action: 'folder.moved', objectType: 'folder', companyId,
    details: { from: { fy: b.fy, path: b.path }, to: { fy: b.to_fy, path: to }, files: inside.length, document_ids: inside.map(({ d }) => d.id) } });
  res.json({ ok: true, fy: b.to_fy, path: to });
}));

documentsRouter.post('/companies/:companyId/folders/delete', requireRight('deleteFolder'), h(async (req, res) => {
  const companyId = String(req.params.companyId);
  await assertCompany(req.user!, companyId);
  const b = parse(z.object({ fy: zFy, path: z.string().max(2000).default('') }), req.body);
  const { path, inside: found } = await filesInFolder(companyId, b.fy, b.path);
  const inside = found.map(({ d }) => d);
  await Promise.all(inside.map((d) => softDeleteDocument(d.id, req.user!.id)));
  await auditReq(req, { action: 'folder.deleted', objectType: 'folder', companyId,
    details: { fy: b.fy, path, files: inside.length, document_ids: inside.map((d) => d.id) } });
  res.json({ ok: true, deleted: inside.length });
}));
