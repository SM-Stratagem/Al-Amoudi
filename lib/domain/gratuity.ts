/**
 * End-of-service gratuity estimate, UAE Federal Decree-Law 33 of 2021:
 * nothing under one year; 21 days' basic pay a year for the first five
 * years, 30 days a year after; part years pro rata; capped at two years'
 * pay. Unpaid days are not service. A day's pay is basic / 30.
 *
 * Pure, and run in the browser: the salary never reaches the server.
 */
export interface Gratuity { years: number; gratuityDays: number; dailyPay: number; amount: number; capped: boolean }

const DAY = 86_400_000;
const plusYears = (from: Date, n: number) => Date.UTC(from.getUTCFullYear() + n, from.getUTCMonth(), from.getUTCDate());

/** Annual leave earned and not taken by the last day: this leave year's share
 *  of the allowance, plus what was carried in, less what was taken. The whole
 *  year's allowance is not owed to somebody who leaves a month into it. */
export function leaveOwed(o: { yearFrom: string; endedOn: string; perYear: number; carried: number; taken: number }): number {
  const from = new Date(`${o.yearFrom}T00:00:00Z`);
  const share = (Date.parse(`${o.endedOn}T00:00:00Z`) + DAY - from.getTime()) / (plusYears(from, 1) - from.getTime());
  return Math.round(Math.max(0, o.perYear * Math.max(0, share) + o.carried - o.taken) * 10) / 10;
}

/** `startedOn` and `endedOn` (the last working day) are YYYY-MM-DD, both counted. */
export function gratuity(o: { startedOn: string; endedOn: string; monthlyBasic: number; unpaidDays?: number }): Gratuity {
  const start = new Date(`${o.startedOn}T00:00:00Z`);
  const end = Date.parse(`${o.endedOn}T00:00:00Z`) + DAY - Math.max(0, o.unpaidDays ?? 0) * DAY;
  const basic = Math.max(0, o.monthlyBasic || 0);
  let years = 0;
  if (end > start.getTime()) {
    /* whole years by anniversary, so exactly one year is exactly 1 whatever the leap days */
    let whole = new Date(end).getUTCFullYear() - start.getUTCFullYear();
    if (plusYears(start, whole) > end) whole--;
    years = whole + (end - plusYears(start, whole)) / (plusYears(start, whole + 1) - plusYears(start, whole));
  }
  const gratuityDays = years < 1 ? 0 : 21 * Math.min(years, 5) + 30 * Math.max(0, years - 5);
  const dailyPay = basic / 30;
  const full = gratuityDays * dailyPay, cap = 24 * basic;
  return { years, gratuityDays, dailyPay, amount: Math.round(Math.min(full, cap) * 100) / 100, capped: full > cap };
}
