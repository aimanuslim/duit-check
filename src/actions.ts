// Use-cases that combine storage + pure logic. Views call these.
import { ALERT_STATEMENT, addStatement, deleteTxns, getStatement, isPending, listAccounts, listRules, listTxns, putTxns, saveRule, updateTxn, type Txn } from './db';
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

export async function importStatement(s: ParsedStatement): Promise<{ count: number; categorised: number; matched: number }> {
  const id = statementKey(s);
  if (await getStatement(id)) throw new Error('Statement ni dah import sebelum ni.');
  const added = await addStatement(id, s);
  const matched = await absorbPending(added);
  await applyRules();
  const ids = new Set(added.map((t) => t.id));
  const after = (await listTxns()).filter((t) => ids.has(t.id));
  return { count: added.length, categorised: after.filter((t) => t.categoryId).length, matched };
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
  await deleteTxns([...pairs.keys()]);
  return pairs.size;
}

/** Save checked alert rows as provisional txns. Returns ids (for undo). Rows already saved are skipped. */
export async function saveAlerts(items: AlertTxn[]): Promise<string[]> {
  const existing = new Set((await listTxns()).map((t) => t.id));
  const now = Date.now();
  const txns: Txn[] = items
    .filter((a) => a.accountId)
    .map((a) => ({
      id: `${ALERT_STATEMENT}:${a.key}`,
      statementId: ALERT_STATEMENT,
      accountId: a.accountId,
      date: a.date,
      description: `${a.kind === 'fpx' ? 'FPX' : 'Kad'} · ${a.merchant}${a.time ? ` · ${a.time}` : ''} (alert)`,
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
