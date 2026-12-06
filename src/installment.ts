// Instalments (EPP, Atome, AEON…): a commitment that runs for N months, then stops. Pure.
import type { Account, Commitment, Statement, Txn } from './db';
import { cleanMerchant } from './parse/util';

export interface Installment {
  startMonth: string; // YYYY-MM of payment 1
  months: number;
}

const idx = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return y * 12 + (m - 1);
};
const ymOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
export const addMonths = (ym: string, n: number) => ymOf(idx(ym) + n);

export interface InstallmentStatus {
  n: number; // which payment this month is (1-based); <1 not started, >months finished
  months: number;
  endMonth: string;
  state: 'upcoming' | 'active' | 'ended';
  /** still to pay after this month's payment */
  remainingAfterSen: number;
}

export function installmentStatus(inst: Installment, amountSen: number, month: string): InstallmentStatus {
  const n = idx(month) - idx(inst.startMonth) + 1;
  const state = n < 1 ? 'upcoming' : n > inst.months ? 'ended' : 'active';
  return { n, months: inst.months, endMonth: addMonths(inst.startMonth, inst.months - 1), state, remainingAfterSen: Math.max(0, inst.months - Math.max(n, 0)) * amountSen };
}

export interface InstallmentSuggestion {
  key: string; // stable id for dismissing: merchant|start|months
  name: string;
  keyword: string;
  amountSen: number;
  accountId: string;
  installment: Installment;
  n: number; // as seen in the latest txn
}

/** "XIAOMI 11th/12 (RM166)" -> n=11, months=12 */
const PATTERN = /\b(\d{1,2})(?:st|nd|rd|th)?\s*\/\s*(\d{1,2})\b/i;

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
 * Spot instalments in card statements ("XIAOMI 11th/12") that aren't tracked yet.
 * Months follow when the bill is paid (charge on 27 Oct -> Oct statement -> paid in the Nov cycle).
 * Uses the latest charge per merchant; skips finished ones and ones you dismissed or already added.
 */
export function suggestInstallments(txns: Txn[], accounts: Account[], commitments: Commitment[], dismissed: string[], month: string, statements: Statement[] = []): InstallmentSuggestion[] {
  const stmtDate = new Map(statements.map((s) => [s.id, s.statementDate]));
  const cards = new Set(accounts.filter((a) => a.kind === 'credit_card').map((a) => a.id));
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
  const tracked = new Set(commitments.filter((c) => c.installment).map((c) => (c.keyword || c.name).toUpperCase()));
  const out: InstallmentSuggestion[] = [];
  for (const [name, { t, n, months }] of latest) {
    const installment = { startMonth: addMonths(cardPaidMonth(t, stmtDate), -(n - 1)), months };
    const key = `${name}|${installment.startMonth}|${months}`;
    if (tracked.has(name) || dismissed.includes(key)) continue;
    if (installmentStatus(installment, 0, month).state === 'ended') continue;
    out.push({ key, name, keyword: name, amountSen: -t.amountSen, accountId: t.accountId, installment, n });
  }
  return out;
}
