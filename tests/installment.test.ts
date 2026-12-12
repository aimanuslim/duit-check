import { describe, expect, it } from 'vitest';
import { cycleState } from '../src/cycle';
import { TRANSFER_CATEGORY_ID, type Account, type Category, type Commitment, type Cycle, type Statement, type Txn } from '../src/db';
import { addMonths, baseline, cardPaidMonth, installmentProgress, suggestInstallments } from '../src/installment';

const acc = (id: string, kind: Account['kind']): Account => ({ id, bank: 'ambank', kind, name: id, product: id, last4: '0000', holderRole: 'P', parentId: null, createdAt: 0, updatedAt: 0 });
const accounts = [acc('sav', 'savings'), acc('amb', 'credit_card'), acc('visa', 'credit_card')];
let n = 0;
const tx = (p: Partial<Txn>): Txn => ({ id: `t${n++}`, statementId: 's', accountId: 'amb', date: '2026-10-27', description: '', merchant: '', amountSen: 0, balanceSen: null, categoryId: '', catSource: '', transferPairId: null, note: '', createdAt: 0, updatedAt: 0, ...p });
const DEC = Date.parse('2026-12-05');
const com = (over: Partial<Commitment> = {}): Commitment => ({ id: 'x', name: 'XIAOMI', amountSen: 16_600, keyword: 'XIAOMI', installment: { startMonth: '2026-01', months: 12, paidBefore: 11, asOfMonth: '2026-11' }, categoryId: '', accountId: 'amb', order: 0, createdAt: DEC, updatedAt: 0, ...over });
const cyc = (startDate: string, ticks: Cycle['ticks'] = []): Cycle => ({ id: startDate, startDate, salarySen: 0, anchors: [{ at: 0, date: startDate, cashSen: 0 }], ticks, envelopes: [], createdAt: 0, updatedAt: 0 });
const stmts = [{ id: 's', statementDate: '2026-10-28', accountIds: ['amb'] } as Statement];

describe('progress counts payments, not just months', () => {
  const atome = com({ id: 'a', name: 'Atome kasut', keyword: 'ATOME', amountSen: 5_000, accountId: 'sav', installment: { startMonth: '2026-01', months: 6, paidBefore: 1, asOfMonth: '2026-01' } });
  it('a missed month shows as late, and remaining follows payments', () => {
    const history = [cyc('2026-02-20', [{ itemId: 'a', amountSen: 5_000, at: 1 }]), cyc('2026-04-20', [{ itemId: 'a', amountSen: 5_000, at: 1 }])]; // March skipped
    const p = installmentProgress(atome, '2026-05', history, [], accounts, [])!;
    expect(p).toMatchObject({ n: 5, paid: 3, paidThisMonth: false, late: 1, state: 'active', remainingAfterSen: 2 * 5_000 });
  });
  it('charges with the keyword count in the month they are paid (card: the bill month)', () => {
    const charges = [tx({ accountId: 'visa', statementId: 'alert', date: '2026-01-15', amountSen: -5_000, description: 'ATOME KL' }), tx({ accountId: 'sav', date: '2026-03-05', amountSen: -5_000, description: 'FPX ATOME' })];
    expect(installmentProgress(atome, '2026-03', [], charges, accounts, [])).toMatchObject({ paid: 3, paidThisMonth: true, late: 0 });
  });
  it('paid off early -> ended; settled -> gone after that month', () => {
    const all = [2, 3, 4, 5, 6].map((m) => cyc(`2026-0${m}-01`, [{ itemId: 'a', amountSen: 5_000, at: 1 }]));
    expect(installmentProgress(atome, '2026-07', all, [], accounts, [])!.state).toBe('ended');
    const settled = { ...atome, installment: { ...atome.installment!, settledMonth: '2026-03' } };
    expect(installmentProgress(settled, '2026-03', [], [], accounts, [])!.state).toBe('active');
    expect(installmentProgress(settled, '2026-04', [], [], accounts, [])!.state).toBe('settled');
  });
  it('instalments saved before tracking trust the calendar up to the month they were added', () => {
    const old = com({ installment: { startMonth: '2026-01', months: 12 } });
    expect(baseline(old)).toEqual({ paidBefore: 11, asOfMonth: '2026-11' });
    expect(installmentProgress(old, '2026-12', [], [], accounts, [])).toMatchObject({ n: 12, paid: 11, late: 0, state: 'active' });
  });
});

describe('suggestions', () => {
  const xiaomi = tx({ description: 'XIAOMI 11th/12 (RM166)', merchant: 'XIAOMI', amountSen: -16_600 });
  it('instalment from "11th/12", with its baseline', () => {
    expect(suggestInstallments([xiaomi], accounts, [], [], '2026-12', stmts)).toEqual([
      { key: 'XIAOMI|2026-01|12', kind: 'installment', name: 'XIAOMI', keyword: 'XIAOMI', amountSen: 16_600, accountId: 'amb', installment: { startMonth: '2026-01', months: 12, paidBefore: 11, asOfMonth: '2026-11' }, n: 11 },
    ]);
    expect(suggestInstallments([xiaomi], accounts, [com()], [], '2026-12', stmts)).toEqual([]);
    expect(suggestInstallments([xiaomi], accounts, [], ['XIAOMI|2026-01|12'], '2026-12', stmts)).toEqual([]);
  });
  it('PayLater repayments -> one variable commitment, not per purchase', () => {
    const sp = tx({ accountId: 'visa', date: '2026-11-01', description: 'SPAYLATER REPAYMENT-EC SPKUALA LUMPUR', amountSen: -160_944 });
    const tt = tx({ accountId: 'sav', date: '2026-10-29', description: 'FPX PAYMENT · TikTok PayLater Repa', amountSen: -6_210 });
    const s = suggestInstallments([sp, tt], accounts, [], [], '2026-12', stmts);
    expect(s.map((x) => [x.kind, x.name, x.keyword, x.amountSen, x.accountId])).toEqual([
      ['bnpl', 'SPayLater', 'SPAYLATER', null, 'visa'],
      ['bnpl', 'TikTok PayLater', 'TIKTOK PAYLATER', null, 'sav'],
    ]);
    expect(suggestInstallments([sp], accounts, [com({ id: 'sp', name: 'SPayLater', keyword: 'SPAYLATER', amountSen: null, installment: undefined })], [], '2026-12', stmts)).toEqual([]);
  });
  it('alert rows without a statement: after the 28th goes to the next statement', () => {
    const paid = (date: string) => cardPaidMonth(tx({ statementId: 'alert', date }), new Map());
    expect(paid('2026-11-27')).toBe('2026-12');
    expect(paid('2026-11-29')).toBe('2027-01');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
  });
});

describe('instalments in the cycle', () => {
  const cats = new Map<string, Category>([[TRANSFER_CATEGORY_ID, { id: TRANSFER_CATEGORY_ID, name: 'P', emoji: '', bucket: 'pindahan', zakatDeduct: false, order: 0, createdAt: 0, updatedAt: 0 }]]);
  const novStmts = [
    { id: 'amb-nov', statementDate: '2026-11-28', accountIds: ['amb'], closings: { amb: 50_000 } },
    { id: 'visa-nov', statementDate: '2026-11-28', accountIds: ['visa'], closings: { visa: 90_000 } },
  ] as unknown as Statement[];
  it('charged on a DIFFERENT card than registered -> still found inside that card’s bill', () => {
    const charge = tx({ statementId: 'visa-nov', accountId: 'visa', date: '2026-11-27', amountSen: -16_600, description: 'XIAOMI 12th/12' });
    const s = cycleState(cyc('2026-12-21'), [charge], accounts, novStmts, [com()], cats);
    expect(s.items.find((i) => i.id === 'x')!.coveredBy).toMatchObject({ billItemId: 'bill:visa' });
    expect(s.unpaidSen).toBe(50_000 + 90_000);
    expect(s.endingInstallments.map((e) => e.name)).toEqual(['XIAOMI']);
  });
  it('gone the cycle after it is paid off', () => {
    const charge = tx({ statementId: 'visa-nov', accountId: 'visa', date: '2026-11-27', amountSen: -16_600, description: 'XIAOMI 12th/12' });
    expect(cycleState(cyc('2027-01-21'), [charge], accounts, novStmts, [com()], cats).items.find((i) => i.id === 'x')).toBeUndefined();
  });
});
