// Runs only when MAE_OCR points at OCR text of a real MAE screenshot on your machine. Never commit it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAlerts } from '../src/alerts';
import type { Account } from '../src/db';

const file = process.env.MAE_OCR;

describe.skipIf(!file)('real MAE OCR', () => {
  it(String(file), () => {
    const r = parseAlerts(readFileSync(file!, 'utf8'), [{ id: 'sav', bank: 'maybank', kind: 'savings' } as Account]);
    for (const i of r.items) console.log(i.date, i.amountSen, i.dateGuessed ? '(agak)' : '', '|', i.merchant);
    console.log('unknown:', r.unknown);
    expect(r.items.length).toBeGreaterThan(0);
  });
});
