/** How names are tidied for display. Run: npm run test:names */
import assert from 'node:assert/strict';
import { properName } from '../server/shared.ts';

const cases: [string, string][] = [
  ['BK CONSTRUCTION & COMPANY', 'BK Construction & Company'],
  ['ravi KUMAR', 'Ravi Kumar'],
  ['  deepak   sharma ', 'Deepak Sharma'],
  ['SHARMA TRADERS PVT LTD', 'Sharma Traders Pvt Ltd'],
  ['MEHTA & SONS (HUF)', 'Mehta & Sons (HUF)'],
  ['GUPTA ASSOCIATES LLP', 'Gupta Associates LLP'],
  ['SKY TRADERS', 'Sky Traders'],
  ['a.k. gupta', 'A.K. Gupta'],
  ["ram's kitchen", "Ram's Kitchen"],
  ["d'souza", "D'Souza"],
  ['M/S HDFC agencies', 'M/S HDFC Agencies'],
  ['GSTR-1 filing', 'GSTR-1 Filing'],
  ['ROC / MCA', 'ROC / MCA'],
  ['income tax', 'Income Tax'],
  ['dr. smt. sunita', 'Dr. Smt. Sunita'],
  ['article assistant', 'Article Assistant'],
  ['SHREE GANESH ENTERPRISES II', 'Shree Ganesh Enterprises II'],
  ['ICICI BANK', 'ICICI Bank'],
];
for (const [from, to] of cases) {
  assert.equal(properName(from), to, from);
  assert.equal(properName(to), to, `${to} stays as it is`);
}
console.log(`names: ${cases.length * 2} checks passed`);
