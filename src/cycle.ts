// Pure maths for the current gaji-to-gaji cycle. No IndexedDB.
import { isPending, type Account, type Category, type Commitment, type Cycle, type Statement, type Tick, type Txn } from './db';

export interface ChecklistItem {
  id: string; // commitment id or "bill:<accountId>"
  name: string;
  amountSen: number | null; // what's counted as unpaid; null = unknown (no fixed amount, never paid before)
  /** amount is a guess: last time you paid this (variable commitments like bil letrik) */
  estimated: boolean;
  categoryId: string;
  accountId: string; // paid from
  fromCard: boolean; // paid with a credit card -> adds to next card bill instead of cash
  isBill: boolean;
  billDate: string; // statement date for card bills
  tick: Tick | null;
  /** the real txn that shows this was paid (so it isn't deducted twice) */
  matchedTxnId: string | null;
}

export interface EnvelopeState {
  categoryId: string;
  budgetSen: number;
  spentSen: number;
  leftSen: number; // max(0, budget - spent)
}

export interface CycleState {
  cashSen: number;
  anchorDate: string;
  nextBillSen: number; // card spend since the bill this cycle pays (paid next cycle)
  unpaidSen: number; // checklist items not ticked
  reservedSen: number; // envelope money not yet spent
  freeSen: number; // spending power = cash - nextBill - unpaid - reserved
  items: ChecklistItem[];
  envelopes: EnvelopeState[];
  cashTxns: Txn[]; // counted in cash since the last anchor
}

const isCash = (a: Account | undefined) => !!a && (a.kind === 'savings' || a.kind === 'current');

/** The card statement each card's bill comes from: latest statement on or before the cycle start. */
export function billStatements(cycle: Cycle, statements: Statement[], accounts: Account[]): Map<string, Statement> {
  const out = new Map<string, Statement>();
  for (const a of accounts) {
    if (a.kind !== 'credit_card') continue;
    const s = statements.filter((st) => st.accountIds.includes(a.id) && st.statementDate <= cycle.startDate).sort((x, y) => y.statementDate.localeCompare(x.statementDate))[0];
    if (s) out.set(a.id, s);
  }
  return out;
}

/** Last amount you ticked for an item in earlier cycles (for commitments with no fixed amount). */
export function lastPaid(itemId: string, history: Cycle[], before: Cycle): number | null {
  const older = history.filter((c) => c.id !== before.id && c.startDate <= before.startDate).sort((a, b) => b.startDate.localeCompare(a.startDate));
  for (const c of older) {
    const t = c.ticks.find((x) => x.itemId === itemId);
    if (t) return t.amountSen;
  }
  return null;
}

export function cycleState(cycle: Cycle, txns: Txn[], accounts: Account[], statements: Statement[], commitments: Commitment[], cats: Map<string, Category>, history: Cycle[] = []): CycleState {
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const anchor = cycle.anchors[cycle.anchors.length - 1];
  const bills = billStatements(cycle, statements, accounts);
  const ticks = new Map(cycle.ticks.map((t) => [t.itemId, t]));

  // Checklist = your commitments + one bill per card with something owed on its last statement.
  const items: ChecklistItem[] = commitments.map((c) => ({
    id: c.id,
    name: c.name,
    amountSen: c.amountSen ?? lastPaid(c.id, history, cycle),
    estimated: c.amountSen === null,
    categoryId: c.categoryId,
    accountId: c.accountId,
    fromCard: acc.get(c.accountId)?.kind === 'credit_card',
    isBill: false,
    billDate: '',
    tick: ticks.get(c.id) ?? null,
    matchedTxnId: null,
  }));
  const cashAcc = accounts.find(isCash);
  for (const [cardId, st] of bills) {
    const owed = st.closings?.[cardId];
    if (owed !== undefined && owed <= 0) continue;
    const card = acc.get(cardId)!;
    const id = `bill:${cardId}`;
    items.push({ id, name: `Bil ${card.name}`, amountSen: owed ?? null, estimated: false, categoryId: 'pindahan', accountId: cashAcc?.id ?? '', fromCard: false, isBill: true, billDate: st.statementDate, tick: ticks.get(id) ?? null, matchedTxnId: null });
  }

  // A ticked item is "seen" once a real txn of the same amount appears (paid from the right kind of account).
  const used = new Set<string>();
  for (const it of items) {
    if (!it.tick) continue;
    const want = -it.tick.amountSen;
    const hit = txns.find((t) => !used.has(t.id) && t.amountSen === want && t.date >= cycle.startDate && (it.fromCard ? acc.get(t.accountId)?.kind === 'credit_card' : isCash(acc.get(t.accountId))));
    if (hit) {
      used.add(hit.id);
      it.matchedTxnId = hit.id;
    }
  }

  // Cash: last real balance you entered, plus cash-account txns after it, minus ticked items not yet seen as txns.
  const cashTxns = txns.filter((t) => isCash(acc.get(t.accountId)) && (t.date > anchor.date || (t.date === anchor.date && isPending(t) && t.createdAt > anchor.at)));
  // Ticked after the anchor with no real txn yet -> deduct the tick itself. Once the txn shows up it
  // takes over (counted above if after the anchor; already inside the anchor balance if before).
  const unseenTicks = items.filter((i) => i.tick && !i.fromCard && !i.matchedTxnId && i.tick.at > anchor.at).reduce((s, i) => s + i.tick!.amountSen, 0);
  const cashSen = anchor.cashSen + cashTxns.reduce((s, t) => s + t.amountSen, 0) - unseenTicks;

  // Next card bill: card charges after the statement this cycle pays (or after cycle start if no statement yet).
  let nextBillSen = 0;
  for (const a of accounts) {
    if (a.kind !== 'credit_card') continue;
    const from = bills.get(a.id)?.statementDate ?? cycle.startDate;
    for (const t of txns) {
      if (t.accountId !== a.id || t.date <= from) continue;
      if (t.catSource === 'transfer' || cats.get(t.categoryId)?.bucket === 'pindahan') continue; // card payments
      nextBillSen -= t.amountSen;
    }
  }
  nextBillSen += items.filter((i) => i.tick && i.fromCard && !i.matchedTxnId).reduce((s, i) => s + i.tick!.amountSen, 0);

  const unpaidSen = items.filter((i) => !i.tick).reduce((s, i) => s + (i.amountSen ?? 0), 0);

  const envelopes: EnvelopeState[] = cycle.envelopes.map((e) => {
    const spentSen = -txns.filter((t) => t.categoryId === e.categoryId && t.date >= cycle.startDate).reduce((s, t) => s + t.amountSen, 0);
    return { ...e, spentSen, leftSen: Math.max(0, e.budgetSen - spentSen) };
  });
  const reservedSen = envelopes.reduce((s, e) => s + e.leftSen, 0);

  return {
    cashSen,
    anchorDate: anchor.date,
    nextBillSen,
    unpaidSen,
    reservedSen,
    freeSen: cashSen - nextBillSen - unpaidSen - reservedSen,
    items,
    envelopes,
    cashTxns,
  };
}

/** Best guess of today's cash: last statement running balance + alert/manual txns after it. */
export function estimateCash(txns: Txn[], accounts: Account[]): number | null {
  const cashIds = new Set(accounts.filter(isCash).map((a) => a.id));
  let total = 0;
  let any = false;
  for (const id of cashIds) {
    const rows = txns.filter((t) => t.accountId === id);
    const last = rows.filter((t) => t.balanceSen !== null).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))[0];
    if (!last) continue;
    any = true;
    total += last.balanceSen! + rows.filter((t) => isPending(t) && t.date > last.date).reduce((s, t) => s + t.amountSen, 0);
  }
  return any ? total : null;
}

/** Latest txn in a pendapatan-bucket category named like gaji, in the last 14 days: suggests a new cycle. */
export function salaryHint(txns: Txn[], cats: Map<string, Category>, today: string): Txn | null {
  const from = new Date(Date.parse(today) - 14 * 86_400_000).toISOString().slice(0, 10);
  return txns.filter((t) => t.amountSen > 0 && t.date >= from && /gaji/i.test(cats.get(t.categoryId)?.name ?? '')).sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}
