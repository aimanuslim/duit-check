import { describe, expect, it } from 'vitest';
import { parseAlerts } from '../src/alerts';
import type { Account } from '../src/db';
import { matchPending } from '../src/engine';
import type { Txn } from '../src/db';

const acc = (id: string, kind: Account['kind'], product: string, last4: string): Account => ({ id, bank: 'maybank', kind, name: id, product, last4, holderRole: 'P', parentId: null, createdAt: 0, updatedAt: 0 });
const accounts = [
  acc('visa', 'credit_card', 'VISA IKHWAN GOLD', '9999'),
  acc('amex', 'credit_card', 'AMERICAN EXPRESS IKHWAN', '0001'),
  acc('sav', 'savings', 'PERSONAL SAVER-i', '1234'),
];

// Shaped like iOS "Extract Text from Image" output of a stacked Notification Center screenshot.
const stacked = `Tarikh: 2026-11-30
Maybank2u: Card Tr... Sat 5:10 PM
You've just spent RM 22.00 at
LLAOLLAO-AEON SHAH ALAM
SHAH ALAM MY with your Visa
Ikhwan Petronas Gold ending 999...
Maybank2u: FPX P... Sat 11:55 AM
Successful payment of RM39.60 to
TIKTOK SHO on 28 Nov 2026
11:55:00. Did not perform this
transaction? Please call 03-5891...
Maybank2u: Card T... Sat 10:34 AM
You've just spent RM 135.60 at
WATSON'S SEKSYEN 13 SHAH
SELANGOR MY with your Visa
Ikhwan Petronas Gold ending 999...
Maybank2u: Card Tr... Sat 6:50 AM
You've just spent RM 33.33 at
LAZADA-EC LEVEL 22, MENARA
WORLDWIDE NO. 198, JALAN
BUKIT BINTANG KUALA LUMPUR...`;

describe('alert parser', () => {
  const r = parseAlerts(stacked, accounts, '2026-12-01');
  it('reads every notification, newest first as shown', () => {
    expect(r.baseDate).toBe('2026-11-30');
    expect(r.items.map((i) => [i.date, i.time, i.amountSen, i.merchant, i.accountId])).toEqual([
      ['2026-11-28', '17:10', -2200, 'LLAOLLAO-AEON SHAH ALAM SHAH ALAM', 'visa'],
      ['2026-11-28', '11:55', -3960, 'TIKTOK SHO', 'sav'],
      ['2026-11-28', '10:34', -13560, "WATSON'S SEKSYEN 13 SHAH SELANGOR", 'visa'],
      ['2026-11-28', '06:50', -3333, 'LAZADA-EC LEVEL 22', ''], // card line cut off: you pick
    ]);
    expect(r.unknown).toEqual([]);
  });

  it('expanded single notification with full card number', () => {
    const one = parseAlerts(
      `Maybank2u: Card\nTransaction Sat 10:34 AM\nYou've just spent RM 135.60 at\nWATSON'S SEKSYEN 13 SHAH\nSELANGOR MY with your Visa\nIkhwan Petronas Gold ending 9999.\nView your receipt now.`,
      accounts,
      '2026-11-30',
    );
    expect(one.items[0]).toMatchObject({ date: '2026-11-28', amountSen: -13560, last4: '9999', accountId: 'visa', cardHint: 'Visa Ikhwan Petronas Gold' });
  });

  it('same notification in two screenshots is kept once', () => {
    expect(parseAlerts(stacked + '\n' + stacked, accounts, '2026-12-01').items).toHaveLength(4);
  });

  it('resolves iOS stamps against the screenshot date', () => {
    const t = (stamp: string) => parseAlerts(`Tarikh: 2026-11-30\nMaybank2u: Card Tr... ${stamp}\nYou've just spent RM 1.00 at X with your Visa Ikhwan Gold ending 9999.`, accounts).items[0];
    expect(t('Yesterday 9:05 PM')).toMatchObject({ date: '2026-11-29', time: '21:05' });
    expect(t('8:00 AM')).toMatchObject({ date: '2026-11-30', time: '08:00' });
    expect(t('Mon 12:30 PM')).toMatchObject({ date: '2026-11-23', time: '12:30' }); // 30 Nov is a Monday -> last week's
    expect(t('21/11/2026')).toMatchObject({ date: '2026-11-21' });
  });

  it('tolerates OCR noise and reports what it could not read', () => {
    const r2 = parseAlerts(`Maybank 2u Card Tr Sat 1:00 PM\nYou’ve just spent RM 1 ,234 . 50 at SHELL\nMaybank2u: DuitNow\nYou have received RM50.00 from ALI`, accounts, '2026-11-30');
    expect(r2.items[0]).toMatchObject({ amountSen: -123450, merchant: 'SHELL' });
    expect(r2.unknown).toHaveLength(1);
  });
});

describe('matchPending', () => {
  const t = (id: string, accountId: string, date: string, amountSen: number) => ({ id, accountId, date, amountSen }) as Txn;
  it('matches same account + amount within 3 days, closest first, once each', () => {
    const m = matchPending(
      [t('p1', 'visa', '2026-11-28', -2200), t('p2', 'visa', '2026-11-28', -2200), t('p3', 'visa', '2026-11-01', -500)],
      [t('r1', 'visa', '2026-11-29', -2200), t('r2', 'amex', '2026-11-28', -2200), t('r3', 'visa', '2026-11-10', -500)],
    );
    expect([...m]).toEqual([['p1', 'r1']]);
  });
});
