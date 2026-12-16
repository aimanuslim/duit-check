// Pure maths for the current gaji-to-gaji cycle. No IndexedDB.
import { installmentProgress, type InstallmentStatus } from './installment';
import { isPending, type Account, type Category, type Commitment, type Cycle, type Statement, type Tick, type Txn } from './db';

export interface ChecklistItem {
  id: string; // commitment id or "bill:<accountId>"
  name: string;
  amountSen: number | null; // what's counted as unpaid; null = unknown (no fixed amount, never paid before)
  /** amount is a guess: last time you paid this (variable commitments like bil letrik) */
  estimated: boolean;
  estimate: Estimate | null;
  categoryId: string;
  accountId: string; // paid from
  fromCard: boolean; // paid with a credit card -> adds to next card bill instead of cash
  isBill: boolean;
  billDate: string; // statement date for card bills
  tick: Tick | null;
  /** the real txn that shows this was paid (so it isn't deducted twice) */
  matchedTxnId: string | null;
  /** instalment progress for this cycle's month, if it's an instalment */
  inst: InstallmentStatus | null;
  /** instalment whose charge is already on a card statement this cycle pays: not counted again */
  coveredBy: { billItemId: string; statementDate: string; txnId: string } | null;
  /** how an unlinked tick was paid: cash (Savers), card (next bill) or other (ATM cash / e-wallet: already out) */
  via: TickVia | null;
}

export type TickVia = 'cash' | 'card' | 'other';
export const VIA_LABEL: Record<TickVia, string> = { cash: 'Savers / semasa', card: 'Kad kredit', other: 'Lain-lain (cash tangan, e-wallet)' };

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
  /** instalments whose last payment falls in this cycle: money freed up from next cycle */
  endingInstallments: Array<{ name: string; amountSen: number; endMonth: string }>;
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

export interface Estimate {
  maxSen: number; // what gets reserved: the highest month, so you don't under-reserve
  avgSen: number;
  months: number; // how many months it's based on
  source: 'ticks' | 'txns' | 'mixed';
}

export const ESTIMATE_WINDOW = 6;

/**
 * Estimate for a commitment with no fixed amount (bil letrik…): the highest of the last 6 months.
 * Payments you ticked (linked or not) are the truth for their cycle's month, whatever gateway paid
 * them. Older months, before you used the checklist, come from money-out txns with the keyword
 * (2 payments in a month are summed); txns already linked to a tick aren't counted twice.
 */
export function estimateCommitment(c: Pick<Commitment, 'id' | 'keyword'>, txns: Txn[], history: Cycle[], before: Pick<Cycle, 'id' | 'startDate'>): Estimate | null {
  const byMonth = new Map<string, { v: number; tick: boolean }>();
  const linked = new Set(history.flatMap((h) => h.ticks.map((t) => t.txnId).filter(Boolean)));
  const kw = (c.keyword ?? '').trim().toUpperCase();
  if (kw)
    for (const t of txns) {
      if (t.amountSen >= 0 || t.date >= before.startDate || linked.has(t.id) || !`${t.description} ${t.merchant}`.toUpperCase().includes(kw)) continue;
      const m = t.date.slice(0, 7);
      byMonth.set(m, { v: (byMonth.get(m)?.v ?? 0) - t.amountSen, tick: false });
    }
  for (const h of history) {
    if (h.id === before.id || h.startDate > before.startDate) continue;
    const t = h.ticks.find((x) => x.itemId === c.id);
    if (t) byMonth.set(h.startDate.slice(0, 7), { v: t.amountSen, tick: true });
  }
  const recent = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, ESTIMATE_WINDOW).map(([, x]) => x);
  if (!recent.length) return null;
  const vals = recent.map((x) => x.v);
  const ticks = recent.filter((x) => x.tick).length;
  return { maxSen: Math.max(...vals), avgSen: Math.round(vals.reduce((s, v) => s + v, 0) / vals.length), months: vals.length, source: ticks === recent.length ? 'ticks' : ticks ? 'mixed' : 'txns' };
}

export function cycleState(cycle: Cycle, txns: Txn[], accounts: Account[], statements: Statement[], commitments: Commitment[], cats: Map<string, Category>, history: Cycle[] = []): CycleState {
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const anchor = cycle.anchors[cycle.anchors.length - 1];
  const bills = billStatements(cycle, statements, accounts);
  const ticks = new Map(cycle.ticks.map((t) => [t.itemId, t]));

  // Checklist = your commitments + one bill per card with something owed on its last statement.
  // Instalments show while payments are due: not before they start, not once paid off or settled.
  const month = cycle.startDate.slice(0, 7);
  const allCycles = [cycle, ...history.filter((h) => h.id !== cycle.id)];
  const progress = new Map(commitments.map((c) => [c.id, installmentProgress(c, month, allCycles, txns, accounts, statements)]));
  const running = commitments.filter((c) => !['upcoming', 'ended', 'settled'].includes(progress.get(c.id)?.state ?? ''));
  const items: ChecklistItem[] = running.map((c) => ({
    id: c.id,
    inst: progress.get(c.id) ?? null,
    coveredBy: null,
    via: null,
    name: c.name,
    ...(() => {
      const estimate = c.amountSen === null ? estimateCommitment(c, txns, history, cycle) : null;
      return { amountSen: c.amountSen ?? estimate?.maxSen ?? null, estimated: c.amountSen === null, estimate };
    })(),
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
    items.push({ id, name: `Bil ${card.name}`, amountSen: owed ?? null, estimated: false, estimate: null, inst: null, coveredBy: null, via: null, categoryId: 'pindahan', accountId: cashAcc?.id ?? '', fromCard: false, isBill: true, billDate: st.statementDate, tick: ticks.get(id) ?? null, matchedTxnId: null });
  }

  // Instalment already charged on a card statement whose bill you pay this cycle: it's inside that bill.
  // Any card counts (you may have used a different card this month); its own card is checked first.
  for (const it of items) {
    const amt = it.amountSen;
    if (!it.inst || amt === null || it.tick) continue;
    const kw = (commitments.find((c) => c.id === it.id)?.keyword || it.name).toUpperCase();
    const order = [...bills.keys()].sort((a, b) => Number(b === it.accountId) - Number(a === it.accountId));
    for (const cardId of order) {
      const st = bills.get(cardId)!;
      if (st.closings?.[cardId] === undefined) continue; // bill amount unknown -> keep counting the instalment
      const hit = txns.find((t) => t.statementId === st.id && t.accountId === cardId && t.amountSen === -amt && `${t.description} ${t.merchant}`.toUpperCase().includes(kw));
      if (hit) {
        it.coveredBy = { billItemId: `bill:${cardId}`, statementDate: st.statementDate, txnId: hit.id };
        break;
      }
    }
  }

  // A ticked item is "seen" once its real txn exists: the one you picked, else a txn of the same amount
  // (paid from the right kind of account) since the cycle started.
  const byId = new Map(txns.map((t) => [t.id, t]));
  const used = new Set<string>(items.flatMap((i) => (i.tick?.txnId && byId.has(i.tick.txnId) ? [i.tick.txnId] : [])));
  for (const it of items) {
    if (!it.tick) continue;
    if (it.tick.txnId && byId.has(it.tick.txnId)) {
      it.matchedTxnId = it.tick.txnId;
      continue;
    }
    // Not linked: paid the way you said when ticking (older ticks: the commitment's own account).
    it.via = it.tick.via ?? (it.fromCard ? 'card' : 'cash');
    if (it.via === 'other') continue;
    const want = -it.tick.amountSen;
    const wantCard = it.via === 'card';
    // 'Tick je' (or 'Bukan ni'): a txn already in the app when you ticked isn't it, e.g. last month's late
    // payment that happens to fall inside this cycle. Only txns added afterwards (MAE paste, statement) can match.
    const fresh = it.tick.freshOnly ? it.tick.at : -Infinity;
    const hit = txns.find((t) => !used.has(t.id) && t.amountSen === want && t.date >= cycle.startDate && t.createdAt > fresh && (wantCard ? acc.get(t.accountId)?.kind === 'credit_card' : isCash(acc.get(t.accountId))));
    if (hit) {
      used.add(hit.id);
      it.matchedTxnId = hit.id;
    }
  }

  // Cash: last real balance you entered, plus cash-account txns after it, minus ticked items not yet seen as txns.
  const cashTxns = txns.filter((t) => isCash(acc.get(t.accountId)) && (t.date > anchor.date || (t.date === anchor.date && isPending(t) && t.createdAt > anchor.at)));
  // Ticked after the anchor with no real txn yet -> deduct the tick itself. Once the txn shows up it
  // takes over (counted above if after the anchor; already inside the anchor balance if before).
  const unseenTicks = items.filter((i) => i.tick && i.via === 'cash' && !i.matchedTxnId && i.tick.at > anchor.at).reduce((s, i) => s + i.tick!.amountSen, 0);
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
  nextBillSen += items.filter((i) => i.tick && i.via === 'card' && !i.matchedTxnId).reduce((s, i) => s + i.tick!.amountSen, 0);

  const unpaidSen = items.filter((i) => !i.tick && !i.coveredBy).reduce((s, i) => s + (i.amountSen ?? 0), 0);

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
    // last payment: this one completes it (or it's being settled this month)
    endingInstallments: items
      .filter((i) => i.inst && (i.inst.paid + (i.inst.paidThisMonth || i.tick || i.coveredBy ? 0 : 1) >= i.inst.months || commitments.find((c) => c.id === i.id)?.installment?.settledMonth === month))
      .map((i) => ({ name: i.name, amountSen: i.amountSen ?? 0, endMonth: i.inst!.endMonth })),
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

export interface Candidate {
  txn: Txn;
  reason: string; // why it's suggested, shown under the row
}

/**
 * Txns that could be the payment for a checklist item: money out since the cycle started, from any
 * savings/current account or card (you may pay a bill differently each month), not already picked for
 * another item. Best guesses first: name/keyword in the description, then same/close amount, then its
 * usual account, then newest. Payment gateway names don't matter: you pick.
 */
export function paymentCandidates(item: ChecklistItem, cycle: Cycle, txns: Txn[], accounts: Account[], keyword = '', limit = 5): Candidate[] {
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const taken = new Set(cycle.ticks.filter((t) => t.itemId !== item.id && t.txnId).map((t) => t.txnId!));
  const words = [keyword, ...item.name.replace(/^Bil\s+/i, '').split(/\s+/)].map((w) => w.trim().toUpperCase()).filter((w) => w.length >= 3);
  const want = item.amountSen;
  const scored = txns
    .filter((t) => t.amountSen < 0 && t.date >= cycle.startDate && !taken.has(t.id) && (isCash(acc.get(t.accountId)) || acc.get(t.accountId)?.kind === 'credit_card'))
    .map((t) => {
      const hay = `${t.description} ${t.merchant}`.toUpperCase();
      const named = words.some((w) => hay.includes(w));
      const exact = want !== null && -t.amountSen === want;
      const close = want !== null && !exact && Math.abs(-t.amountSen - want) <= want * 0.2;
      const usual = t.accountId === item.accountId;
      const score = (named ? 100 : 0) + (exact ? 50 : close ? 20 : 0) + (usual ? 10 : 0);
      const reason = [named && 'nama sama', exact && 'amaun sama', close && 'amaun dekat'].filter(Boolean).join(' · ');
      return { txn: t, reason, score };
    })
    .sort((a, b) => b.score - a.score || b.txn.date.localeCompare(a.txn.date));
  return scored.slice(0, limit).map(({ txn, reason }) => ({ txn, reason }));
}
