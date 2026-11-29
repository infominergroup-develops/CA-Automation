/** The periods offered for a task. Run: npm run test:period */
import assert from 'node:assert/strict';
import { periodsFor } from '../src/period.ts';

const nov = new Date(2026, 10, 29); // 29 November 2026
const monthly = periodsFor('monthly', nov);
assert.equal(monthly.usual, 'October 2026', 'last month');
assert.deepEqual(monthly.options.slice(0, 4), ['January 2027', 'December 2026', 'November 2026', 'October 2026']);
const quarterly = periodsFor('quarterly', nov);
assert.equal(quarterly.usual, 'Q2 (Jul–Sep) FY 2026-27', 'last quarter');
assert.deepEqual(quarterly.options.slice(0, 2), ['Q4 (Jan–Mar) FY 2026-27', 'Q3 (Oct–Dec) FY 2026-27']);
assert.equal(periodsFor('quarterly', new Date(2026, 4, 10)).usual, 'Q4 (Jan–Mar) FY 2025-26', 'in May, the last quarter is in the year before');
assert.equal(periodsFor('yearly', nov).usual, 'FY 2025-26', 'last financial year');
assert.equal(periodsFor('yearly', new Date(2027, 1, 1)).usual, 'FY 2025-26', 'February is still FY 2026-27, so the last one is 2025-26');
assert.deepEqual(periodsFor('once', nov).options, []);
console.log('period: 8 checks passed');
