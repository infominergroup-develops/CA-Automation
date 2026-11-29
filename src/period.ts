/** Periods offered for a task, by how often its work comes back. Quarters and years follow India's financial year (April–March). */
export type Frequency = 'once' | 'monthly' | 'quarterly' | 'yearly';
export const FREQUENCY_LABEL: Record<Frequency, string> = { once: 'One-off', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const QUARTERS = ['Q1 (Apr–Jun)', 'Q2 (Jul–Sep)', 'Q3 (Oct–Dec)', 'Q4 (Jan–Mar)'];
const fy = (start: number) => `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`;

/**
 * The periods to choose from, newest first, and the one to start on: the last period that has ended, since work such
 * as a GST return or an ITR is usually for the month, quarter or year just gone. One-off work has none (typed freely).
 */
export function periodsFor(frequency: Frequency, today = new Date()): { options: string[]; usual: string } {
  const y = today.getFullYear(), m = today.getMonth(); // m: 0 = January
  if (frequency === 'monthly') {
    const options = Array.from({ length: 16 }, (_, i) => { const d = new Date(y, m + 2 - i, 1); return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`; });
    return { options, usual: options[3] }; // two ahead, this month, then last month
  }
  if (frequency === 'quarterly') {
    const q = Math.floor(((m + 9) % 12) / 3); // 0 = Apr–Jun
    const fyStart = m >= 3 ? y : y - 1;
    const options = Array.from({ length: 9 }, (_, i) => {
      const k = q + 1 - i; // one ahead, this quarter, then back
      const start = fyStart + Math.floor(k / 4);
      return `${QUARTERS[((k % 4) + 4) % 4]} ${fy(start)}`;
    });
    return { options, usual: options[2] };
  }
  if (frequency === 'yearly') {
    const fyStart = m >= 3 ? y : y - 1;
    const options = Array.from({ length: 5 }, (_, i) => fy(fyStart + 1 - i));
    return { options, usual: options[2] };
  }
  return { options: [], usual: '' };
}
