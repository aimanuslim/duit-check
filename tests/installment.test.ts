import { describe, expect, it } from 'vitest';
import { cycleState } from '../src/cycle';
import { TRANSFER_CATEGORY_ID, type Account, type Category, type Commitment, type Cycle, type Statement, type Txn } from '../src/db';
import { addMonths, cardPaidMonth, installmentStatus, suggestInstallments } from '../src/installment';

const acc = (id: string, kind: Account['kind']): Account => ({ id, bank: 'ambank', kind, name: id, product: id, last4: '0000', holderRole: 'P', parentId: null, createdAt: 0, updatedAt: 0 });
const accounts = [acc('sav', 'savings'), acc('amb', 'credit_card')];
const tx = (p: Partial<Txn>): Txn => ({ id: Math.random().toString(36), statementId: 's', accountId: 'amb', date: '2026-10-27', description: '', merchant: '', amountSen: 0, balanceSen: null, categoryId: '', catSource: '', transferPairId: null, note: '', createdAt: 0, updatedAt: 0, ...p });
const inst = (over: Partial<Commitment> = {}): Commitment => ({ id: 'x', name: 'XIAOMI', amountSen: 16_600, keyword: 'XIAOMI', installment: { startMonth: '2025-12', months: 12 }, categoryId: '', accountId: 'amb', order: 0, createdAt: 0, updatedAt: 0, ...over });

describe('installmentStatus', () => {
  it('counts payments by month, knows the end and what is left', () => {
    expect(addMonths('2025-12', 11)).toBe('2026-11');
    expect(installmentStatus({ startMonth: '2025-12', months: 12 }, 16_600, '2026-10')).toEqual({ n: 11, months: 12, endMonth: '2026-11', state: 'active', remainingAfterSen: 16_600 });
    expect(installmentStatus({ startMonth: '2025-12', months: 12 }, 16_600, '2026-12').state).toBe('ended');
    expect(installmentStatus({ startMonth: '2027-01', months: 6 }, 1_000, '2026-12')).toMatchObject({ state: 'upcoming', remainingAfterSen: 6_000 });
  });
});

describe('suggestInstallments', () => {
  const xiaomi = tx({ description: 'XIAOMI 11th/12 (RM166)', merchant: 'XIAOMI', amountSen: -16_600 });
  const stmts = [{ id: 's', statementDate: '2026-10-28' } as Statement];
  it('spots "11th/12" on a card; months follow when the bill is paid (Oct statement -> Nov cycle)', () => {
    expect(suggestInstallments([xiaomi, tx({ description: 'XIAOMI 10th/12 (RM166)', date: '2026-09-27', amountSen: -16_600 })], accounts, [], [], '2026-12', stmts)).toEqual([
      { key: 'XIAOMI|2026-01|12', name: 'XIAOMI', keyword: 'XIAOMI', amountSen: 16_600, accountId: 'amb', installment: { startMonth: '2026-01', months: 12 }, n: 11 },
    ]);
  });
  it('the last payment charged in Nov is still shown in the Dec cycle', () => {
    const s = suggestInstallments([xiaomi], accounts, [], [], '2026-12', stmts)[0];
    expect(installmentStatus(s.installment, s.amountSen, '2026-12')).toMatchObject({ n: 12, state: 'active' });
  });
  it('alert rows without a statement: after the 28th goes to the next statement', () => {
    const paid = (date: string) => cardPaidMonth(tx({ statementId: 'alert', date }), new Map());
    expect(paid('2026-11-27')).toBe('2026-12');
    expect(paid('2026-11-29')).toBe('2027-01');
  });
  it('skips tracked, dismissed, finished, and non-card rows', () => {
    expect(suggestInstallments([xiaomi], accounts, [inst()], [], '2026-11')).toEqual([]);
    expect(suggestInstallments([xiaomi], accounts, [], ['XIAOMI|2026-01|12'], '2026-11', stmts)).toEqual([]);
    expect(suggestInstallments([xiaomi], accounts, [], [], '2027-01', stmts)).toEqual([]);
    expect(suggestInstallments([{ ...xiaomi, accountId: 'sav' }], accounts, [], [], '2026-11')).toEqual([]);
  });
});

describe('instalments in the cycle', () => {
  const cats = new Map<string, Category>([[TRANSFER_CATEGORY_ID, { id: TRANSFER_CATEGORY_ID, name: 'P', emoji: '', bucket: 'pindahan', zakatDeduct: false, order: 0, createdAt: 0, updatedAt: 0 }]]);
  const cycle = (startDate: string): Cycle => ({ id: startDate, startDate, salarySen: 0, anchors: [{ at: 0, date: startDate, cashSen: 0 }], ticks: [], envelopes: [], createdAt: 0, updatedAt: 0 });
  it('shows only while running, flags the last month, counted as unpaid', () => {
    const s = cycleState(cycle('2026-11-21'), [], accounts, [], [inst()], cats);
    expect(s.items[0].inst).toMatchObject({ n: 12, months: 12 });
    expect(s.endingInstallments).toEqual([{ name: 'XIAOMI', amountSen: 16_600, endMonth: '2026-11' }]);
    expect(s.unpaidSen).toBe(16_600);
    expect(cycleState(cycle('2026-12-21'), [], accounts, [], [inst()], cats).items).toEqual([]);
  });
});
