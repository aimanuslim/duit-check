import { describe, expect, it } from 'vitest';
import { cycleState, estimateCash, paymentCandidates, salaryHint } from '../src/cycle';
import { ALERT_STATEMENT, TRANSFER_CATEGORY_ID, type Account, type Category, type Commitment, type Cycle, type Statement, type Txn } from '../src/db';

const acc = (id: string, kind: Account['kind']): Account => ({ id, bank: 'maybank', kind, name: id, product: id, last4: '0000', holderRole: 'P', parentId: null, createdAt: 0, updatedAt: 0 });
const accounts = [acc('sav', 'savings'), acc('visa', 'credit_card'), acc('amex', 'credit_card')];
const cat = (id: string, bucket: Category['bucket'], name = id): Category => ({ id, name, emoji: '', bucket, zakatDeduct: false, order: 0, createdAt: 0, updatedAt: 0 });
const cats = new Map([cat('makan', 'keperluan'), cat('sewa', 'keperluan'), cat('gaji', 'pendapatan', 'Gaji'), cat(TRANSFER_CATEGORY_ID, 'pindahan')].map((c) => [c.id, c]));
const stmt = (id: string, date: string, accountIds: string[], closings?: Record<string, number>): Statement => ({ id, parserId: 'x', label: id, statementDate: date, accountIds, txnCount: 0, reconciled: true, importedAt: 0, createdAt: 0, updatedAt: 0, closings });
let n = 0;
const tx = (p: Partial<Txn>): Txn => ({ id: `t${n++}`, statementId: 's', accountId: 'sav', date: '2026-12-01', description: '', merchant: '', amountSen: 0, balanceSen: null, categoryId: '', catSource: '', transferPairId: null, note: '', createdAt: 0, updatedAt: 0, ...p });
const com = (id: string, amountSen: number, accountId: string): Commitment => ({ id, name: id, amountSen, categoryId: 'sewa', accountId, order: 0, createdAt: 0, updatedAt: 0 });

const statements = [stmt('card-nov', '2026-11-28', ['visa', 'amex'], { visa: 300_000, amex: 0 })];
const commitments = [com('sewa', 150_000, 'sav'), com('netflix', 5_000, 'visa')];
const cycle: Cycle = {
  id: 'c1',
  startDate: '2026-12-21',
  salarySen: 1_000_000,
  anchors: [{ at: 1000, date: '2026-12-21', cashSen: 1_000_000 }],
  ticks: [
    { itemId: 'bill:visa', amountSen: 300_000, at: 2000 },
    { itemId: 'sewa', amountSen: 150_000, at: 2000 }, // paid, but no txn for it yet
  ],
  envelopes: [{ categoryId: 'makan', budgetSen: 80_000 }],
  createdAt: 0,
  updatedAt: 0,
};
const txns = [
  tx({ statementId: ALERT_STATEMENT, date: '2026-12-22', amountSen: -2_000, categoryId: 'makan' }), // cash spend
  tx({ date: '2026-12-23', amountSen: -300_000, categoryId: TRANSFER_CATEGORY_ID }), // paid the visa bill
  tx({ accountId: 'visa', date: '2026-12-23', amountSen: 300_000, categoryId: TRANSFER_CATEGORY_ID }), // card side of it
  tx({ accountId: 'visa', date: '2026-12-01', amountSen: -5_000, categoryId: 'makan' }), // after last statement -> next bill
  tx({ accountId: 'visa', date: '2026-11-20', amountSen: -3_000 }), // on the bill already being paid
  tx({ date: '2026-12-20', amountSen: -999 }), // before the cash anchor
];

describe('cycleState', () => {
  const s = cycleState(cycle, txns, accounts, statements, commitments, cats);
  it('builds the checklist: commitments + one bill per card that owes something', () => {
    expect(s.items.map((i) => [i.id, i.amountSen, !!i.tick, i.matchedTxnId !== null])).toEqual([
      ['sewa', 150_000, true, false],
      ['netflix', 5_000, false, false],
      ['bill:visa', 300_000, true, true],
    ]);
  });
  it('cash = anchor + cash txns after it - ticked items with no txn yet (no double count)', () => {
    expect(s.cashSen).toBe(1_000_000 - 2_000 - 300_000 - 150_000);
  });
  it('next card bill = card spend after the statement being paid, excluding card payments', () => {
    expect(s.nextBillSen).toBe(5_000);
  });
  it('envelopes and spending power', () => {
    expect(s.envelopes[0]).toMatchObject({ spentSen: 2_000, leftSen: 78_000 }); // card food on 1 Dec was before this cycle
    expect(s.unpaidSen).toBe(5_000);
    expect(s.freeSen).toBe(548_000 - 5_000 - 5_000 - 78_000);
  });
  it('card food inside the cycle counts in the envelope too', () => {
    const more = [...txns, tx({ accountId: 'visa', date: '2026-12-22', amountSen: -4_000, categoryId: 'makan' })];
    const s2 = cycleState(cycle, more, accounts, statements, commitments, cats);
    expect(s2.envelopes[0].spentSen).toBe(6_000);
    expect(s2.nextBillSen).toBe(9_000);
    expect(s2.cashSen).toBe(548_000); // card spend doesn't touch cash
  });
  it('setting the real balance later resets the base', () => {
    const later = { ...cycle, anchors: [...cycle.anchors, { at: 9000, date: '2026-12-24', cashSen: 500_000 }] };
    expect(cycleState(later, txns, accounts, statements, commitments, cats).cashSen).toBe(500_000);
  });
  it('once the sewa transfer shows up, the tick stops being deducted on its own', () => {
    const paid = [...txns, tx({ statementId: ALERT_STATEMENT, date: '2026-12-22', amountSen: -150_000, createdAt: 3000 })];
    expect(cycleState(cycle, paid, accounts, statements, commitments, cats).cashSen).toBe(548_000);
  });
});

describe('variable commitments (bil letrik)', () => {
  const letrik: Commitment = { ...com('letrik', 0, 'sav'), amountSen: null };
  it('first cycle: amount unknown, not counted, not guessed', () => {
    const s = cycleState({ ...cycle, ticks: [] }, txns, accounts, statements, [letrik], cats);
    expect(s.items[0]).toMatchObject({ id: 'letrik', amountSen: null, estimated: true });
    expect(s.unpaidSen).toBe(300_000); // only the visa bill
  });
  it('without keyword: highest of earlier ticks (last 6 cycles)', () => {
    const prev = (id: string, startDate: string, amountSen: number): Cycle => ({ ...cycle, id, startDate, ticks: [{ itemId: 'letrik', amountSen, at: 1 }] });
    const old = [prev('c1', '2026-04-20', 99_999), ...[16_475, 20_010, 15_000, 18_000, 17_000, 16_000].map((v, i) => prev(`p${i}`, `2026-${String(i + 5).padStart(2, '0')}-20`, v))];
    const cur: Cycle = { ...cycle, ticks: [] };
    const s = cycleState(cur, txns, accounts, statements, [letrik], cats, [...old, cur]);
    expect(s.items[0]).toMatchObject({ amountSen: 20_010, estimated: true, estimate: { maxSen: 20_010, months: 6, source: 'ticks' } }); // April's 999.99 is outside the window
    expect(s.unpaidSen).toBe(300_000 + 20_010);
  });
  it('with keyword: monthly totals from transactions, max of last 6 months', () => {
    const tnb = (date: string, amountSen: number) => tx({ accountId: 'visa', date, amountSen, description: 'MY TNB-EC BANGSAR MY', merchant: 'MY TNB-EC' });
    const hist = [tnb('2026-09-01', -16_475), tnb('2026-10-01', -10_000), tnb('2026-10-15', -9_000), tnb('2026-11-01', -15_000), tnb('2026-12-25', -50_000)];
    const s = cycleState({ ...cycle, ticks: [] }, [...txns, ...hist], accounts, statements, [{ ...letrik, keyword: 'TNB' }], cats);
    // Oct = 100 + 90 summed; Dec 25 is inside this cycle so not history
    expect(s.items[0].estimate).toEqual({ maxSen: 19_000, avgSen: Math.round((16_475 + 19_000 + 15_000) / 3), months: 3, source: 'txns' });
  });
});

describe('helpers', () => {
  it('estimates cash from the last running balance plus later alerts', () => {
    const t = [tx({ date: '2026-11-30', amountSen: -100, balanceSen: 50_000 }), tx({ statementId: ALERT_STATEMENT, date: '2026-12-02', amountSen: -2_000 })];
    expect(estimateCash(t, accounts)).toBe(48_000);
  });
  it('suggests a new cycle from a recent Gaji txn', () => {
    const g = tx({ date: '2026-12-21', amountSen: 1_000_000, categoryId: 'gaji' });
    expect(salaryHint([g], cats, '2026-12-22')?.id).toBe(g.id);
    expect(salaryHint([g], cats, '2027-01-30')).toBeNull();
  });
});

describe('linked ticks & payment candidates', () => {
  const pay = tx({ statementId: ALERT_STATEMENT, date: '2026-12-22', amountSen: -149_000, description: 'MBB CT TUAN RUMAH * sewa dis26 (MAE)', merchant: 'TUAN RUMAH' });
  const other = tx({ statementId: ALERT_STATEMENT, date: '2026-12-23', amountSen: -150_000, description: 'MBB CT KAWAN * hutang (MAE)', merchant: 'KAWAN' });
  const base = { ...cycle, ticks: [] as Cycle['ticks'] };
  it('candidates: name/keyword first, then exact/close amount; other items’ picks excluded', () => {
    const s = cycleState(base, [...txns, pay, other], accounts, statements, commitments, cats);
    const sewa = s.items.find((i) => i.id === 'sewa')!;
    const c = paymentCandidates(sewa, base, [...txns, pay, other], accounts, 'TUAN RUMAH');
    expect(c.map((x) => [x.txn.id, x.reason])).toEqual([
      [pay.id, 'nama sama · amaun dekat'],
      [other.id, 'amaun sama'],
      [txns[1].id, ''], // the RM3,000 bill payment, still listed but last
      [txns[0].id, ''],
    ]);
    const picked = { ...base, ticks: [{ itemId: 'bill:visa', amountSen: 150_000, at: 1, txnId: other.id }] };
    expect(paymentCandidates(sewa, picked, [...txns, pay, other], accounts, 'TUAN RUMAH').map((x) => x.txn.id)).not.toContain(other.id);
  });
  it('a linked tick is matched to its txn even when the amount differs from the commitment', () => {
    const c2 = { ...base, ticks: [{ itemId: 'sewa', amountSen: 149_000, at: 2000, txnId: pay.id }] };
    const s = cycleState(c2, [...txns, pay], accounts, statements, commitments, cats);
    expect(s.items.find((i) => i.id === 'sewa')!.matchedTxnId).toBe(pay.id);
    expect(s.cashSen).toBe(1_000_000 - 2_000 - 300_000 - 149_000); // the txn counts, the tick isn't deducted again
  });
});

describe('card instalment inside the card bill', () => {
  const xiaomi: Commitment = { ...com('xiaomi', 16_600, 'visa'), name: 'XIAOMI', keyword: 'XIAOMI', installment: { startMonth: '2026-01', months: 12 } };
  const charge = tx({ id: 'x11', statementId: 'card-nov', accountId: 'visa', date: '2026-11-27', amountSen: -16_600, description: 'XIAOMI 11th/12 (RM166)', merchant: 'XIAOMI' });
  const base = { ...cycle, ticks: [] as Cycle['ticks'] };
  it('charge on the statement this cycle pays -> covered by that bill, not counted twice', () => {
    const s = cycleState(base, [...txns, charge], accounts, statements, [xiaomi], cats);
    expect(s.items.find((i) => i.id === 'xiaomi')!.coveredBy).toEqual({ billItemId: 'bill:visa', statementDate: '2026-11-28', txnId: 'x11' });
    expect(s.unpaidSen).toBe(300_000); // the visa bill only
  });
  it('no charge found, or the bill amount unknown -> still counted', () => {
    expect(cycleState(base, txns, accounts, statements, [xiaomi], cats).unpaidSen).toBe(300_000 + 16_600);
    const noClosing = [stmt('card-nov', '2026-11-28', ['visa', 'amex'])];
    expect(cycleState(base, [...txns, charge], accounts, noClosing, [xiaomi], cats).items.find((i) => i.id === 'xiaomi')!.coveredBy).toBeNull();
  });
});

describe('pay by any method', () => {
  const tnb: Commitment = { ...com('tnb', 15_820, 'sav'), name: 'Bil TNB', keyword: 'TNB' };
  const cardTnb = tx({ accountId: 'visa', statementId: ALERT_STATEMENT, date: '2026-12-22', amountSen: -15_820, description: 'MY TNB-EC', merchant: 'MY TNB-EC' });
  const base = { ...cycle, ticks: [] as Cycle['ticks'] };
  it('candidates include cards even when the commitment is paid from Savers', () => {
    const s = cycleState(base, [...txns, cardTnb], accounts, statements, [tnb], cats);
    const item = s.items.find((i) => i.id === 'tnb')!;
    expect(paymentCandidates(item, base, [...txns, cardTnb], accounts, 'TNB')[0]).toMatchObject({ txn: { id: cardTnb.id }, reason: 'nama sama · amaun sama' });
  });
  it('linked to the card charge: cash untouched, it sits in the next card bill once', () => {
    const before = cycleState(base, [...txns, cardTnb], accounts, statements, [tnb], cats);
    const c2 = { ...base, ticks: [{ itemId: 'tnb', amountSen: 15_820, at: 2000, txnId: cardTnb.id }] };
    const after = cycleState(c2, [...txns, cardTnb], accounts, statements, [tnb], cats);
    expect(after.cashSen).toBe(before.cashSen);
    expect(after.nextBillSen).toBe(before.nextBillSen);
    expect(after.unpaidSen).toBe(before.unpaidSen - 15_820);
  });
  it('tick je: cash deducts cash, card adds to next bill, other touches neither', () => {
    const at = (via: 'cash' | 'card' | 'other') => cycleState({ ...base, ticks: [{ itemId: 'tnb', amountSen: 15_820, at: 2000, via }] }, txns, accounts, statements, [tnb], cats);
    const none = cycleState(base, txns, accounts, statements, [tnb], cats);
    expect([at('cash').cashSen - none.cashSen, at('cash').nextBillSen - none.nextBillSen]).toEqual([-15_820, 0]);
    expect([at('card').cashSen - none.cashSen, at('card').nextBillSen - none.nextBillSen]).toEqual([0, 15_820]);
    expect([at('other').cashSen - none.cashSen, at('other').nextBillSen - none.nextBillSen]).toEqual([0, 0]);
  });
  it('variable estimate uses ticked payments over keyword months, whatever gateway paid them', () => {
    const letrik: Commitment = { ...com('letrik', 0, 'sav'), amountSen: null, keyword: 'TNB' };
    const old = tx({ date: '2026-09-02', amountSen: -9_000, description: 'FPX TNB' });
    const viaIpay = tx({ accountId: 'visa', date: '2026-10-03', amountSen: -21_000, description: 'IPAY88*MYUNIFI' });
    const prev: Cycle = { ...cycle, id: 'p', startDate: '2026-10-20', ticks: [{ itemId: 'letrik', amountSen: 21_000, at: 1, txnId: viaIpay.id }] };
    const s = cycleState(base, [old, viaIpay], accounts, statements, [letrik], cats, [prev, base]);
    expect(s.items[0].estimate).toEqual({ maxSen: 21_000, avgSen: 15_000, months: 2, source: 'mixed' });
  });
});

describe('tick je: only txns added after the tick can match', () => {
  const mama: Commitment = { ...com('mama', 70_000, 'sav'), name: 'Mama' };
  // last month's payment, paid late so it falls inside this cycle; already in the app (createdAt 100)
  const late = tx({ date: '2026-12-22', amountSen: -70_000, description: 'TRANSFER · MAMA · nov26', createdAt: 100 });
  const base = { ...cycle, ticks: [] as Cycle['ticks'] };
  it('old-style tick auto-matches it (the bug); a fresh-only tick does not, and deducts cash', () => {
    const old = cycleState({ ...base, ticks: [{ itemId: 'mama', amountSen: 70_000, at: 5000, via: 'cash' }] }, [...txns, late], accounts, statements, [mama], cats);
    expect(old.items.find((i) => i.id === 'mama')!.matchedTxnId).toBe(late.id);
    const fresh = cycleState({ ...base, ticks: [{ itemId: 'mama', amountSen: 70_000, at: 5000, via: 'cash', freshOnly: true }] }, [...txns, late], accounts, statements, [mama], cats);
    expect(fresh.items.find((i) => i.id === 'mama')!.matchedTxnId).toBeNull();
    expect(fresh.cashSen).toBe(old.cashSen - 70_000);
  });
  it('this month’s payment pasted later matches, and the tick stops being deducted', () => {
    const dec = tx({ statementId: ALERT_STATEMENT, date: '2026-12-23', amountSen: -70_000, description: 'TRANSFER · MAMA · dec26', createdAt: 9000 });
    const s = cycleState({ ...base, ticks: [{ itemId: 'mama', amountSen: 70_000, at: 5000, via: 'cash', freshOnly: true }] }, [...txns, late, dec], accounts, statements, [mama], cats);
    expect(s.items.find((i) => i.id === 'mama')!.matchedTxnId).toBe(dec.id);
  });
});
