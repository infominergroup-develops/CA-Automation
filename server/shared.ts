import path from 'node:path';
import fs from 'node:fs/promises';
import { fileTypeFromBuffer, fileTypeFromFile, type FileTypeResult } from 'file-type';
import { z } from 'zod';

/**
 * Rules and wording shared by the SQLite server and the Firestore server, so both behave the same.
 * Must not import a database module.
 */

/* ---------- Input validation ---------- */

export const zId = z.uuid();
export const zText = (max: number) => z.string().trim().max(max);

// Kept in capitals inside names: business forms, tax words, banks without vowels-only spelling, Roman numerals.
const KEEP_UPPER = new Set(['LLP', 'HUF', 'OPC', 'AOP', 'BOI', 'GST', 'TDS', 'TCS', 'PAN', 'TAN', 'ITR', 'ROC', 'MCA', 'CA', 'CS', 'CMA', 'CEO', 'CFO',
  'HR', 'IT', 'SBI', 'ICICI', 'IDBI', 'IDFC', 'UCO', 'LIC', 'ONGC', 'NGO', 'NRI', 'USA', 'UK', 'UAE', 'EPF', 'ESI', 'ESIC', 'PF', 'MSME', 'KYC',
  'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII']);
// Short words with no vowel that are words, not initials, so they are capitalised (Pvt Ltd, Mr, Dr).
const NOT_INITIALS = new Set(['PVT', 'LTD', 'MR', 'MRS', 'MS', 'DR', 'SMT', 'ST', 'JR', 'SR', 'MFG', 'BLDG', 'DEPT', 'BROS']);

/**
 * A name as it should look: each word with a capital first letter and the rest small ("ravi KUMAR" -> "Ravi Kumar").
 * Initials and abbreviations stay in capitals: words with no vowel (BK, HDFC, GSTR) and the list above (LLP, HUF, II).
 * shortcut: mixed-case brands (iPhone, McDonald) lose their casing; add them to KEEP_UPPER-style lists if that matters.
 */
export function properName(s: string): string {
  return s.replace(/\s+/g, ' ').trim().replace(/\p{L}+/gu, (w, at: number, all: string) => {
    const up = w.toUpperCase();
    if (KEEP_UPPER.has(up)) return up;
    if (/^s$/i.test(w) && /['\u2019]/.test(all[at - 1] ?? '')) return 's'; // Ram's
    if (w.length > 1 && !NOT_INITIALS.has(up) && !/[AEIOUY]/i.test(w)) return up;
    return up[0] + w.slice(1).toLowerCase();
  });
}
/** zText for a person's or client's name, stored tidied by properName. */
export const zName = (max: number) => zText(max).transform(properName);
export const zFy = z.string().regex(/^20\d{2}-\d{2}$/, 'Use a financial year like 2025-26');
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const zMobile = z.string().trim().transform((s) => s.replace(/[\s-]/g, '').replace(/^(\+91|0)/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number'));
export const zEmail = z.string().trim().toLowerCase().pipe(z.email());
/** A sign-in name: 3-40 lowercase letters, numbers, dots, dashes or underscores, starting with a letter or number. */
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/;
export const zUsername = z.string().trim().toLowerCase().regex(USERNAME_RE, 'Use 3-40 letters, numbers, dots, dashes or underscores, starting with a letter or number');
export const zPan = z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Invalid PAN');
export const zGstin = z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN');

export const TASK_TYPES = ['GST return', 'TDS return', 'Income tax return', 'Bookkeeping', 'Bank reconciliation',
  'Audit', 'ROC filing', 'Certificate', 'Other'] as const;

/** What a client sees instead of internal statuses. */
export const CLIENT_STATUS: Record<string, string> = {
  requested: 'Received', assigned: 'Received', in_progress: 'In progress', rework: 'In progress',
  submitted: 'Under review', approved: 'Completed', cancelled: 'Cancelled',
};

export const NON_TASK = ['Training', 'Internal meeting', 'Admin', 'Client visit', 'Travel'] as const;

/* ---------- Privacy notice ---------- */

/** Purposes for which client personal data is processed. Only `service` is required to use the portal. */
export const PURPOSES = [
  { code: 'service', required: true, label: 'Providing the accounting, tax and compliance services you engaged us for, including storing your documents and preparing your reports and returns.' },
  { code: 'updates', required: false, label: 'Sending you task updates, document reminders and reports on WhatsApp and SMS.' },
] as const;

export const NOTICE_SETTING_KEYS = ['firm_name', 'privacy_notice_version', 'grievance_officer_name',
  'grievance_officer_email', 'grievance_officer_phone', 'dpdp_response_days'] as const;

export function privacyNotice(s: Record<(typeof NOTICE_SETTING_KEYS)[number], string>) {
  return {
    version: s.privacy_notice_version,
    firm: s.firm_name,
    purposes: PURPOSES,
    dataCollected: [
      'Your name, mobile number and email address',
      'Business and tax identifiers (PAN, GSTIN) of the companies we serve for you',
      'Financial records and documents you upload, and reports generated from your books',
      'Sign-in records (time, IP address, device) kept for security',
    ],
    rights: [
      'See a summary of the personal data we hold about you (download it any time from this page)',
      'Ask for correction or completion of inaccurate data',
      'Ask for erasure, subject to records we must legally keep (tax and audit records are typically kept 8 years)',
      'Withdraw consent at any time; this is as easy as giving it, but stops portal access for the purposes withdrawn',
      'Nominate a person to exercise these rights on your behalf',
      'Raise a grievance with our Grievance Officer, and if unresolved, complain to the Data Protection Board of India',
    ],
    retention: 'Documents and financial records are kept for as long as the law requires us to (typically 8 years from the end of the relevant financial year), then deleted. Sign-in records are kept for 1 year.',
    security: 'Documents are encrypted at rest, each file is fingerprinted (SHA-256) and checked on every download, and every access is recorded in a tamper-evident log. Data is hosted in India.',
    grievanceOfficer: {
      name: s.grievance_officer_name,
      email: s.grievance_officer_email,
      phone: s.grievance_officer_phone,
    },
    responseDays: Number(s.dpdp_response_days),
  };
}

/* ---------- Uploads ---------- */

/** Allowed types are decided from the file's bytes, never from its name or the browser's claim. */
const ALLOWED: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  zip: 'application/zip',
};

// Programs and scripts could run on a staff computer, so they are refused whatever they are called inside.
const BLOCKED_NAME = /\.(exe|dll|com|scr|pif|cpl|msi|msp|msc|bat|cmd|ps1|psm1|vbs|vbe|js|jse|mjs|wsf|wsh|hta|jar|apk|app|dmg|iso|sh|bash|lnk|reg|gadget|html?|xhtml|shtml|mht|mhtml|svg)$/i;
const BLOCKED_BYTES = new Set(['exe', 'elf', 'macho', 'msi', 'apk', 'jar', 'class', 'swf', 'dex', 'dmg', 'iso', 'wasm']);
// A file named as one of the types we show must really be one (a "PDF" that is not a PDF is refused).
const CHECKED_NAME = /\.(pdf|jpe?g|png|webp|heic|xlsx|docx|zip)$/i;

/**
 * Any file may be uploaded except programs and scripts. Known types are named from the bytes; text files by their
 * name; anything else is kept as a plain download (application/octet-stream), never shown in the browser.
 */
export async function detectType(buf: Buffer, name: string): Promise<string | null> {
  return BLOCKED_NAME.test(name) ? null : typeOf(await fileTypeFromBuffer(buf), buf, name);
}

/** detectType for an upload saved on disk, of any size: reads only the parts of the file it needs. */
export async function detectFileType(file: string, name: string): Promise<string | null> {
  if (BLOCKED_NAME.test(name)) return null;
  const fh = await fs.open(file);
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(8192), 0, 8192, 0);
    return typeOf(await fileTypeFromFile(file), buffer.subarray(0, bytesRead), name);
  } finally { await fh.close(); }
}

/**
 * A PDF whose "%PDF-" comes after a few stray bytes (blank lines, a byte-order mark), as some insurers' and banks'
 * systems make them. PDF readers accept the header anywhere in the first 1,024 bytes. A "<" before it would be a web
 * page dressed as a PDF, so that is still refused.
 */
function isLatePdf(buf: Buffer): boolean {
  const at = buf.subarray(0, 1024).indexOf('%PDF-');
  return at > 0 && !buf.subarray(0, at).includes('<');
}

function typeOf(t: FileTypeResult | undefined, buf: Buffer, name: string): string | null {
  if (t && BLOCKED_BYTES.has(t.ext)) return null;
  if (t && ALLOWED[t.ext]) return ALLOWED[t.ext];
  if (!t && /\.pdf$/i.test(name) && isLatePdf(buf)) return ALLOWED.pdf;
  // Old Word and Excel share one container with other programs' files (Outlook mail, installers), so the name decides.
  if (t?.ext === 'cfb') return /\.doc$/i.test(name) ? 'application/msword' : /\.xls$/i.test(name) ? 'application/vnd.ms-excel' : 'application/octet-stream';
  if (CHECKED_NAME.test(name)) return null;
  if (!t && !buf.subarray(0, 8192).includes(0)) {
    // CSV, text, GST JSON, ITR XML: shown as text in the viewer, never run.
    return /\.csv$/i.test(name) ? 'text/csv' : /\.(txt|json|xml|log)$/i.test(name) ? 'text/plain' : 'application/octet-stream';
  }
  return t && !/html|xml|svg|javascript/.test(t.mime) ? t.mime : 'application/octet-stream';
}

export function cleanName(name: string) {
  // multer gives latin1-decoded names; restore UTF-8 and strip path and control characters.
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  return path.basename(utf8).replace(/[\u0000-\u001f\u007f"\\/<>:|?*]/g, '_').slice(0, 180) || 'file';
}
