/** A client's constitution, as asked when the client is added. Same list as CONSTITUTIONS in server/firestore/types.ts. */
export const CONSTITUTIONS = [
  'Individual', 'Proprietorship', 'Partnership firm', 'LLP', 'Private limited company', 'Public limited company', 'One person company',
  'Section 8 company', 'HUF', 'Trust', 'Society', 'AOP / BOI', 'Government body', 'Other',
] as const;
export type Constitution = (typeof CONSTITUTIONS)[number];

// Checked in this order: the more specific wording first (an LLP or a private company is also "limited").
const MATCH: [RegExp, Constitution][] = [
  [/one\s*person|\bopc\b/i, 'One person company'],
  [/\bllp\b|limited\s+liability/i, 'LLP'],
  [/section\s*8/i, 'Section 8 company'],
  [/private|\bpvt\b/i, 'Private limited company'],
  [/public|\bltd\b|limited/i, 'Public limited company'],
  [/partner|\bfirm\b/i, 'Partnership firm'],
  [/propriet|\bsole\b/i, 'Proprietorship'],
  [/\bhuf\b|hindu\s+undivided/i, 'HUF'],
  [/trust/i, 'Trust'],
  [/society/i, 'Society'],
  [/\baop\b|\bboi\b|association\s+of\s+persons|body\s+of\s+individuals/i, 'AOP / BOI'],
  [/individual|person/i, 'Individual'],
  [/govern|\bgovt\b|local\s+authority/i, 'Government body'],
];

/** The constitution a spreadsheet cell describes ("Pvt Ltd", "Partnership"), '' for an empty cell, Other if unclear. */
export const constitutionOf = (text: string): Constitution | '' => (!text.trim() ? '' : MATCH.find(([re]) => re.test(text))?.[1] ?? 'Other');
