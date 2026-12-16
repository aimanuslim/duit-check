// Use-cases that combine storage + pure logic. Views call these.
import { ALERT_STATEMENT, addStatement, deleteAccount, setIgnored, deleteTxns, getStatement, isPending, listAccounts, listCycles, listRules, listTxns, putCycle, putTxns, saveRule, uid, updateTxn, type Cycle, type Txn } from './db';
import type { AlertTxn } from './alerts';
import { matchPending, recategorize } from './engine';
import { statementKey } from './parse';
import type { ParsedStatement } from './parse/types';

export async function isDuplicate(s: ParsedStatement): Promise<boolean> {
  return !!(await getStatement(statementKey(s)));
}

/** Re-run transfer pairing + rules over everything not set by hand. Returns how many changed. */
export async function applyRules(): Promise<number> {
  const [txns, accounts, rules] = await Promise.all([listTxns(), listAccounts(), listRules()]);
  const changed = recategorize(txns, accounts, rules);
  await putTxns(changed);
  return changed.length;
}

/**
 * Import a parsed statement. `keep` = account keys to import (default: all). Skipped accounts are
 * remembered so the next import of that bank leaves them unticked. The statement key is always from
 * the full PDF, so re-importing it (even with a different selection) is caught as a duplicate.
 */
export async function importStatement(full: ParsedStatement, keep?: Set<string>): Promise<{ count: number; categorised: number; matched: number }> {
  const id = statementKey(full);
  if (await getStatement(id)) throw new Error('Statement ni dah import sebelum ni.');
  const s = keep ? onlyAccounts(full, keep) : full;
  if (!s.accounts.length) throw new Error('Takde akaun dipilih utk import.');
  for (const a of full.accounts) await setIgnored(a.key, !s.accounts.some((k) => k.key === a.key));
  const added = await addStatement(id, s);
  const matched = await absorbPending(added);
  await applyRules();
  const ids = new Set(added.map((t) => t.id));
  const after = (await listTxns()).filter((t) => ids.has(t.id));
  return { count: added.length, categorised: after.filter((t) => t.categoryId).length, matched };
}

export function onlyAccounts(s: ParsedStatement, keep: Set<string>): ParsedStatement {
  return {
    ...s,
    accounts: s.accounts.filter((a) => keep.has(a.key)).map((a) => (a.parentKey && !keep.has(a.parentKey) ? { ...a, parentKey: null } : a)),
    txns: s.txns.filter((t) => keep.has(t.accountKey)),
    checks: s.checks.filter((c) => keep.has(c.accountKey)),
  };
}

/** Remove an account and its txns, and skip it in future imports. */
export async function removeAccount(id: string): Promise<{ txns: number; statements: number }> {
  const r = await deleteAccount(id);
  await setIgnored(id, true);
  await applyRules();
  return r;
}

/** Real statement rows replace the alert entries they match; your hand-picked category and note carry over. */
async function absorbPending(real: Txn[]): Promise<number> {
  const pending = (await listTxns()).filter(isPending);
  const pairs = matchPending(pending, real);
  if (!pairs.size) return 0;
  const byId = new Map(real.map((t) => [t.id, t]));
  const now = Date.now();
  const updated: Txn[] = [];
  for (const p of pending) {
    const rid = pairs.get(p.id);
    if (!rid) continue;
    const r = byId.get(rid)!;
    updated.push({ ...r, note: p.note || r.note, ...(p.catSource === 'manual' ? { categoryId: p.categoryId, catSource: 'manual' as const } : {}), updatedAt: now });
  }
  await putTxns(updated);
  // Checklist ticks linked to a replaced ⏳ txn now point at its statement row.
  for (const c of await listCycles()) {
    if (!c.ticks.some((t) => t.txnId && pairs.has(t.txnId))) continue;
    await putCycle({ ...c, ticks: c.ticks.map((t) => (t.txnId && pairs.has(t.txnId) ? { ...t, txnId: pairs.get(t.txnId) } : t)) });
  }
  await deleteTxns([...pairs.keys()]);
  return pairs.size;
}

/** Id a MAE row gets when saved (also used to show "dah disimpan" in the preview). */
export const alertTxnId = (accountId: string, key: string) => `${ALERT_STATEMENT}:${accountId}|${key}`;

/** Save checked MAE rows (one account per screenshot) as provisional txns. Returns ids (for undo). Rows already saved are skipped. */
export async function saveAlerts(items: AlertTxn[], accountId: string): Promise<string[]> {
  if (!accountId) return [];
  const existing = new Set((await listTxns()).map((t) => t.id));
  const now = Date.now();
  const txns: Txn[] = items
    .map((a) => ({
      id: alertTxnId(accountId, a.key),
      statementId: ALERT_STATEMENT,
      accountId,
      date: a.date,
      description: `${a.description} (MAE)`,
      merchant: a.merchant,
      amountSen: a.amountSen,
      balanceSen: null,
      categoryId: '',
      catSource: '' as const,
      transferPairId: null,
      note: '',
      createdAt: now,
      updatedAt: now,
    }))
    .filter((t) => !existing.has(t.id));
  await putTxns(txns);
  await applyRules();
  return txns.map((t) => t.id);
}

/**
 * Move a provisional (alert) txn to another account. Statement rows can't move: their account is what
 * the bank printed, and moving one would break that statement's balance check.
 */
export async function moveAlertTxn(t: Txn, accountId: string): Promise<void> {
  if (!isPending(t) || t.accountId === accountId) return;
  // Drop any transfer pairing made for the old account; rules/pairing run again below.
  await updateTxn(t.id, { accountId, ...(t.catSource === 'transfer' ? { categoryId: '', catSource: '' as const } : {}), transferPairId: null });
  await applyRules();
}

export async function undoAlerts(ids: string[]): Promise<void> {
  await deleteTxns(ids);
}

/** Set by hand. categoryId '' = back to auto (rules decide again). */
export async function setCategory(txnId: string, categoryId: string): Promise<void> {
  await updateTxn(txnId, categoryId ? { categoryId, catSource: 'manual', transferPairId: null } : { categoryId: '', catSource: '', transferPairId: null });
  if (!categoryId) await applyRules();
}

/** Make a keyword rule and apply it right away. Returns how many txns it changed. */
export async function addRule(keyword: string, categoryId: string): Promise<number> {
  await saveRule({ keyword, categoryId });
  return applyRules();
}

// ---------- cycle ----------

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** New gaji cycle. Envelopes carry over from the previous cycle; checklist ticks start empty. */
export async function startCycle(input: { startDate: string; salarySen: number; cashSen: number }): Promise<Cycle> {
  const prev = (await listCycles()).at(-1);
  const now = Date.now();
  const c: Cycle = {
    id: uid(),
    startDate: input.startDate,
    salarySen: input.salarySen,
    anchors: [{ at: now, date: todayIso(), cashSen: input.cashSen }],
    ticks: [],
    envelopes: prev?.envelopes.map((e) => ({ ...e })) ?? [],
    createdAt: now,
    updatedAt: now,
  };
  await putCycle(c);
  return c;
}

/** Tick (amountSen) or untick (null) a checklist item. */
/**
 * Tick (amountSen) or untick (null) a checklist item. With `txn`, that txn is the payment: the tick
 * takes its amount, links to it, and gives it the commitment's category (unless you set one by hand).
 */
export async function tickItem(c: Cycle, itemId: string, amountSen: number | null, txn?: Txn, categoryId = '', via?: 'cash' | 'card' | 'other'): Promise<void> {
  const ticks = c.ticks.filter((t) => t.itemId !== itemId);
  if (txn) ticks.push({ itemId, amountSen: -txn.amountSen, at: Date.now(), txnId: txn.id });
  // Ticked without picking a txn: none of the existing ones is it, so only later txns may match.
  else if (amountSen !== null) ticks.push({ itemId, amountSen, at: Date.now(), freshOnly: true, ...(via ? { via } : {}) });
  await putCycle({ ...c, ticks });
  if (txn && categoryId && txn.catSource !== 'manual') await updateTxn(txn.id, { categoryId, catSource: 'manual', transferPairId: null });
}

/** "Bukan ni": the auto-matched txn isn't this payment. Keep the tick, stop matching existing txns. */
export async function rejectAutoMatch(c: Cycle, itemId: string): Promise<void> {
  await putCycle({ ...c, ticks: c.ticks.map((t) => (t.itemId === itemId ? { ...t, freshOnly: true, at: Date.now() } : t)) });
}

/** "Set baki sebenar": your real balance now; everything is counted from here. */
export async function setCash(c: Cycle, cashSen: number): Promise<void> {
  await putCycle({ ...c, anchors: [...c.anchors, { at: Date.now(), date: todayIso(), cashSen }] });
}

export async function setEnvelope(c: Cycle, categoryId: string, budgetSen: number | null): Promise<void> {
  const envelopes = c.envelopes.filter((e) => e.categoryId !== categoryId);
  if (budgetSen !== null && budgetSen > 0) envelopes.push({ categoryId, budgetSen });
  await putCycle({ ...c, envelopes });
}

/** Quick-add a spend (negative) or money in (positive) as a provisional txn; the statement replaces it later. */
export async function quickAdd(input: { amountSen: number; categoryId: string; accountId: string; date: string; merchant: string }): Promise<string> {
  const now = Date.now();
  const merchant = input.merchant.trim().toUpperCase() || (input.amountSen > 0 ? 'DUIT MASUK' : 'BELANJA');
  const t: Txn = {
    id: `${ALERT_STATEMENT}:manual:${uid()}`,
    statementId: ALERT_STATEMENT,
    accountId: input.accountId,
    date: input.date,
    description: `${merchant} (manual)`,
    merchant,
    amountSen: input.amountSen,
    balanceSen: null,
    categoryId: input.categoryId,
    catSource: input.categoryId ? 'manual' : '',
    transferPairId: null,
    note: '',
    createdAt: now,
    updatedAt: now,
  };
  await putTxns([t]);
  if (!input.categoryId) await applyRules();
  return t.id;
}
