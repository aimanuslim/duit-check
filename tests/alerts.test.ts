import { describe, expect, it } from 'vitest';
import { alreadyInStatement, merchantOf, parseAlerts } from '../src/alerts';
import type { Account, Txn } from '../src/db';
import { matchPending } from '../src/engine';

const acc = (id: string, kind: Account['kind']): Account => ({ id, bank: 'maybank', kind, name: id, product: id, last4: '1234', holderRole: 'P', parentId: null, createdAt: 0, updatedAt: 0 });
const accounts = [acc('visa', 'credit_card'), acc('sav', 'savings')];

const EXPECTED = [
  ['2026-12-06', -1500, 'SURAU AL-MANAR PRES'],
  ['2026-12-05', -78485, 'SITI BINTI ALI'],
  ['2026-12-05', -209377, 'ALI BIN ABU'],
  ['2026-12-05', -81527, 'AMERICAN EXPRESS IS'],
  ['2026-12-05', -339422, 'VISA ISLAMIC'],
  ['2026-12-05', -40000, 'MAJLIS AMANAH'],
  ['2026-12-04', -74800, 'ALI BIN ABU'],
  ['2026-12-04', -600, 'MOHD BIN HARU'],
  ['2026-12-04', -1500, 'PERSATUAN IBU BAPA'],
];

// Layout A: each row's lines, then its amount (OCR reads row by row).
const rowByRow = `Tarikh: 2026-12-06
11:14
4G
66
Transactions
Transaction History
DUITNOW QR SURAU AL-MANAR
PRES* QR88346514
-RM 15.00
Yesterday
MBB CT SITI BINTI ALI*
nov26
-RM 784.85
MBB CT ALI BIN ABU *
nov26
-RM 2,093.77
00 AMERICAN EXPRESS IS* XXXX-
XXXX-XXXX
-RM 815.27
00 VISA ISLAMIC * XXXX-XXXX-
XXXX
-RM 3,394.22
2612050703570220
P26339254361056 * MAJLIS
AMANAH
-RM 400.00
4 Dec 2026
MBB CT ALI BIN ABU *
dec26
-RM 748.00
DUITNOW QR MOHD BIN
HARU* QR83858708
-RM 6.00
MBB CT PERSATUAN IBU BAPA *
infaq
-RM 15.00`;

// Layout B: amount on the same line as the row's first line.
const inline = rowByRow.replace(/\n(-RM [\d,.]+)/g, ' $1').replace(/^(.*)\n(.*) (-RM [\d,.]+)$/gm, '$1 $3\n$2');

// Layout C: within each day, all descriptions first, then all amounts (OCR reads column by column).
const columns = `Tarikh: 2026-12-06
Transaction History
DUITNOW QR SURAU AL-MANAR
PRES* QR88346514
-RM 15.00
Yesterday
MBB CT SITI BINTI ALI*
nov26
MBB CT ALI BIN ABU *
nov26
00 AMERICAN EXPRESS IS* XXXX-
XXXX-XXXX
00 VISA ISLAMIC * XXXX-XXXX-
XXXX
2612050703570220
P26339254361056 * MAJLIS
AMANAH
-RM 784.85
-RM 2,093.77
-RM 815.27
-RM 3,394.22
-RM 400.00
4 Dec 2026
MBB CT ALI BIN ABU *
dec26
DUITNOW QR MOHD BIN
HARU* QR83858708
MBB CT PERSATUAN IBU BAPA *
infaq
-RM 748.00
-RM 6.00
-RM 15.00`;

const view = (t: string) => parseAlerts(t, accounts, '2026-12-07').items.map((i) => [i.date, i.amountSen, i.merchant]);

describe('MAE transaction history parser', () => {
  it('layout A (row by row)', () => {
    const r = parseAlerts(rowByRow, accounts, '2026-12-07');
    expect(r.baseDate).toBe('2026-12-06');
    expect(r.accountId).toBe('sav');
    expect(r.items.map((i) => [i.date, i.amountSen, i.merchant])).toEqual(EXPECTED);
    expect(r.unknown).toEqual([]);
    expect(r.items[0].dateGuessed).toBe(false); // above "Yesterday" = today
  });
  it('layout B (amount on the first line)', () => {
    expect(inline).toContain('MBB CT ALI BIN ABU * -RM 2,093.77\nnov26');
    expect(view(inline)).toEqual(EXPECTED);
  });
  it('layout C (amounts at the end of each day)', () => {
    expect(view(columns)).toEqual(EXPECTED);
  });
  it('two overlapping screenshots in one paste: rows kept once', () => {
    const second = `Transaction History\nMBB CT ALI BIN ABU *\ndec26\n-RM 748.00\nDUITNOW QR MOHD BIN\nHARU* QR83858708\n-RM 6.00\nMBB CT PERSATUAN IBU BAPA *\ninfaq\n-RM 15.00\n3 Dec 2026\nMBB CT KEDAI ROTI *\n-RM 9.50`;
    const r = parseAlerts(rowByRow + '\n' + second, accounts, '2026-12-07');
    expect(r.items).toHaveLength(EXPECTED.length + 1); // guessed-date copies of 4 Dec rows dropped
    expect(r.items.at(-1)).toMatchObject({ date: '2026-12-03', amountSen: -950, merchant: 'KEDAI ROTI' });
  });
  it('two identical rows on the same day stay two', () => {
    const t = 'Transaction History\nToday\nDUITNOW QR KOPI* QR1\n-RM 5.00\nDUITNOW QR KOPI* QR2\n-RM 5.00';
    expect(parseAlerts(t, accounts, '2026-12-07').items.map((i) => i.key)).toEqual(['2026-12-07|-500|KOPI|1', '2026-12-07|-500|KOPI|2']);
  });
  it('money in, guessed dates, and a day with no amount', () => {
    const r = parseAlerts('Transaction History\nMBB CT GAJI SDN *\nRM 5,000.00\nsalary\n2 Dec 2026\nKEDAI LUPA\n1 Dec 2026\nKEDAI ROTI *\n-RM 1.00', accounts, '2026-12-07');
    expect(r.items[0]).toMatchObject({ amountSen: 500000, date: '2026-12-03', dateGuessed: true, description: 'MBB CT GAJI SDN * salary' });
    expect(r.unknown).toEqual(['KEDAI LUPA']);
  });

  // Shaped like real OCR of a MAE screenshot (names changed): the amount sits on the row's middle/first
  // line, stray "*" lines, "0O" for "00", glued "-RM", junk after the title.
  it('real-world OCR order', () => {
    const ocr = `Tarikh: 2026-12-06
11:14 9 wthac &
Transactions x
Transaction History Vv Vf
DUITNOW QR SURAU AL-MANAR
-RM 15.00
PRES* QR88346514
Yesterday
*
MBB CT SITI BINTI ALI-RM 784.85
nov26
*
MBB CT ALI BIN ABU-RM 2,093.77
nov26
* -
0O AMERICAN EXPRESS IS* XXXX -RM 815.27
XXXX-XXXX
* - -
00 VISA ISLAMIC * XXXX-XXXX -RM 3,394.22
XXXX
2612050703570220
P26339254361056 * MAJLIS -RM 400.00
AMANAH
4 Dec 2026
*
MBB CT ALI BIN ABU-RM 748.00
dec26
DUITNOW QR MOHD BIN -RM 6.00
HARU* QR83858708
*
MBB CT PERSATUAN IBU BAPA -RM 15.00
infaq`;
    const r = parseAlerts(ocr, accounts, '2026-12-07');
    expect(r.items.map((i) => [i.date, i.amountSen, i.merchant])).toEqual(EXPECTED);
    expect(r.unknown).toEqual([]);
  });
});

describe('merchantOf', () => {
  it('strips prefixes, refs and masked numbers', () => {
    expect(merchantOf('DUITNOW QR SURAU AL-MANAR PRES* QR88346514')).toBe('SURAU AL-MANAR PRES');
    expect(merchantOf('2612050703570220 P26339254361056 * MAJLIS AMANAH')).toBe('MAJLIS AMANAH');
    expect(merchantOf('00 VISA ISLAMIC * XXXX-XXXX-XXXX')).toBe('VISA ISLAMIC');
  });
});

describe('already in a statement', () => {
  it('same account + amount within a day', () => {
    const t = { id: 's#1', statementId: 'stmt', accountId: 'sav', date: '2026-12-05', amountSen: -40000 } as Txn;
    expect(alreadyInStatement({ date: '2026-12-04', amountSen: -40000 }, 'sav', [t])).toBe(true);
    expect(alreadyInStatement({ date: '2026-12-04', amountSen: -40000 }, 'visa', [t])).toBe(false);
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
