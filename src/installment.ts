// Instalments (EPP, Atome, AEON…): a commitment that runs for N payments, then stops. Pure.
// Progress counts payments you actually made (ticks, matching charges), not just calendar months.
import type { Account, Commitment, Cycle, Statement, Txn } from './db';
import { cleanMerchant } from './parse/util';

export interface Installment {
  startMonth: string; // YYYY-MM of payment 1
  months: number;
  /** payments already made up to and including `asOfMonth` (before the app could see them) */
  paidBefore?: number;
  asOfMonth?: string;
  /** settled early in this month: gone from later cycles */
  settledMonth?: string;
}

const idx = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return y * 12 + (m - 1);
};
const ymOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
export const addMonths = (ym: string, n: number) => ymOf(idx(ym) + n);
const monthOfMs = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** Calendar view: which payment falls in `month` (used for suggestions). */
export function calendarN(inst: Pick<Installment, 'startMonth'>, month: string): number {
  return idx(month) - idx(inst.startMonth) + 1;
}

export interface InstallmentStatus {
  n: number; // payment due this month by the calendar (1-based); <1 not started
  months: number;
  paid: number; // payments actually made, including this month's if done
  paidThisMonth: boolean;
  late: number; // payments behind schedule before this month
  endMonth: string; // calendar end
  state: 'upcoming' | 'active' | 'ended' | 'settled';
  /** still to pay after this month's payment */
  remainingAfterSen: number;
}

/** Baseline for instalments saved before payments were tracked: trust the calendar up to the month it was added. */
export function baseline(c: Pick<Commitment, 'createdAt'> & { installment?: Installment }): { paidBefore: number; asOfMonth: string } {
  const inst = c.installment!;
  if (inst.paidBefore !== undefined && inst.asOfMonth) return { paidBefore: inst.paidBefore, asOfMonth: inst.asOfMonth };
  const created = monthOfMs(c.createdAt);
  return { paidBefore: Math.min(inst.months, Math.max(0, calendarN(inst, created) - 1)), asOfMonth: addMonths(created, -1) };
}

/**
 * The month you actually pay a card charge: the cycle after its statement.
 * Statement rows use their statement date; alert/manual rows assume the statement closes on the 28th.
 */
export function cardPaidMonth(t: Txn, stmtDate: Map<string, string>): string {
  const sd = stmtDate.get(t.statementId);
  const billMonth = sd ? sd.slice(0, 7) : Number(t.date.slice(8, 10)) > 28 ? addMonths(t.date.slice(0, 7), 1) : t.date.slice(0, 7);
  return addMonths(billMonth, 1);
}

/**
 * Progress of an instalment in `month`. A month counts as paid when you ticked it in that cycle, or a
 * money-out txn with its keyword and amount was paid that month (card charges count in the month their
 * bill is paid). Months up to `asOfMonth` come from the baseline.
 */
export function installmentProgress(
  c: Commitment,
  month: string,
  history: Cycle[],
  txns: Txn[],
  accounts: Account[],
  statements: Statement[],
): InstallmentStatus | null {
  const inst = c.installment;
  if (!inst || !c.amountSen) return null;
  const { paidBefore, asOfMonth } = baseline(c);
  const cards = new Set(accounts.filter((a) => a.kind === 'credit_card').map((a) => a.id));
  const stmtDate = new Map(statements.map((s) => [s.id, s.statementDate]));
  const kw = (c.keyword || c.name).toUpperCase();
  const paidMonths = new Set<string>();
  for (const h of history) {
    const m = h.startDate.slice(0, 7);
    if (m > asOfMonth && m <= month && h.ticks.some((t) => t.itemId === c.id)) paidMonths.add(m);
  }
  for (const t of txns) {
    if (t.amountSen !== -c.amountSen || !`${t.description} ${t.merchant}`.toUpperCase().includes(kw)) continue;
    const m = cards.has(t.accountId) ? cardPaidMonth(t, stmtDate) : t.date.slice(0, 7);
    if (m > asOfMonth && m <= month) paidMonths.add(m);
  }
  const paid = Math.min(inst.months, paidBefore + paidMonths.size);
  const paidThisMonth = paidMonths.has(month);
  const n = calendarN(inst, month);
  const late = Math.max(0, Math.min(n, inst.months + 1) - 1 - (paid - (paidThisMonth ? 1 : 0)));
  const state =
    inst.settledMonth && inst.settledMonth < month
      ? 'settled'
      : n < 1
        ? 'upcoming'
        : paid >= inst.months && !paidThisMonth
          ? 'ended'
          : 'active';
  return {
    n,
    months: inst.months,
    paid,
    paidThisMonth,
    late,
    endMonth: addMonths(inst.startMonth, inst.months - 1),
    state,
    remainingAfterSen: Math.max(0, inst.months - paid - (paidThisMonth ? 0 : 1)) * c.amountSen,
  };
}

export interface InstallmentSuggestion {
  key: string; // stable id for dismissing
  kind: 'installment' | 'bnpl';
  name: string;
  keyword: string;
  amountSen: number | null; // null for BNPL (varies)
  accountId: string;
  installment?: Required<Pick<Installment, 'startMonth' | 'months' | 'paidBefore' | 'asOfMonth'>>;
  n: number; // as seen in the latest txn (instalments)
}

/** "XIAOMI 11th/12 (RM166)" -> n=11, months=12 */
const PATTERN = /\b(\d{1,2})(?:st|nd|rd|th)?\s*\/\s*(\d{1,2})\b/i;

/** PayLater services whose one repayment covers many purchases: tracked as one variable commitment. */
const BNPL: Array<[keyword: string, name: string]> = [
  ['SPAYLATER', 'SPayLater'],
  ['TIKTOK PAYLATER', 'TikTok PayLater'],
  ['GRAB PAYLATER', 'Grab PayLater'],
];

/**
 * Spot instalments in card statements ("XIAOMI 11th/12") and PayLater repayments that aren't tracked yet.
 * Instalment months follow when the bill is paid (charge on 27 Oct -> Oct statement -> paid in Nov).
 * Skips finished ones and ones you dismissed or already added.
 */
export function suggestInstallments(txns: Txn[], accounts: Account[], commitments: Commitment[], dismissed: string[], month: string, statements: Statement[] = []): InstallmentSuggestion[] {
  const stmtDate = new Map(statements.map((s) => [s.id, s.statementDate]));
  const cards = new Set(accounts.filter((a) => a.kind === 'credit_card').map((a) => a.id));
  const tracked = commitments.map((c) => (c.keyword || c.name).toUpperCase());
  const out: InstallmentSuggestion[] = [];

  const latest = new Map<string, { t: Txn; n: number; months: number }>();
  for (const t of txns) {
    if (!cards.has(t.accountId) || t.amountSen >= 0) continue;
    const m = PATTERN.exec(t.description);
    if (!m) continue;
    const n = Number(m[1]);
    const months = Number(m[2]);
    if (!(months >= 2 && months <= 60 && n >= 1 && n <= months)) continue;
    const name = cleanMerchant(t.description.slice(0, m.index)) || t.merchant;
    const prev = latest.get(name);
    if (!prev || t.date > prev.t.date) latest.set(name, { t, n, months });
  }
  for (const [name, { t, n, months }] of latest) {
    const paidMonth = cardPaidMonth(t, stmtDate);
    const startMonth = addMonths(paidMonth, -(n - 1));
    const key = `${name}|${startMonth}|${months}`;
    if (tracked.includes(name) || dismissed.includes(key)) continue;
    if (calendarN({ startMonth }, month) > months && n >= months) continue; // finished
    out.push({ key, kind: 'installment', name, keyword: name, amountSen: -t.amountSen, accountId: t.accountId, installment: { startMonth, months, paidBefore: n, asOfMonth: paidMonth }, n });
  }

  const since = addMonths(month, -3);
  for (const [kw, name] of BNPL) {
    const hits = txns.filter((t) => t.amountSen < 0 && t.date.slice(0, 7) >= since && `${t.description} ${t.merchant}`.toUpperCase().includes(kw)).sort((a, b) => b.date.localeCompare(a.date));
    const key = `bnpl|${kw}`;
    if (!hits.length || dismissed.includes(key) || tracked.some((k) => k.includes(kw) || kw.includes(k))) continue;
    out.push({ key, kind: 'bnpl', name, keyword: kw, amountSen: null, accountId: hits[0].accountId, n: 0 });
  }
  return out;
}
