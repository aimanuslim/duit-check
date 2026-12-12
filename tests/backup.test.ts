import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { importStatement, removeAccount, moveAlertTxn, saveAlerts, setCategory, startCycle, tickItem, undoAlerts } from '../src/actions';
import { parseAlerts } from '../src/alerts';
import { buildBackupText, NeedsPassphrase, parseBackup, applyImport } from '../src/backup';
import { deleteAll, deleteStatement, getIgnored, listCycles, saveCommitment, exportAll, isPending, listAccounts, listCategories, listStatements, listTxns, saveCategory, seedIfEmpty, setMeta } from '../src/db';
import { parseLines } from '../src/parse';
import { ambankCardLines, maybankSavingsLines } from './fixtures';

beforeEach(async () => {
  await deleteAll();
  await seedIfEmpty();
});

describe('backup', () => {
  it('export -> wipe -> import round-trips identical data', async () => {
    await importStatement(parseLines(maybankSavingsLines));
    await importStatement(parseLines(ambankCardLines));
    await setMeta('zakat', { method: 'tolakan', nisab: { '2026': 2_500_000 } });
    const sewa = await saveCommitment({ name: 'Sewa', amountSen: 150_000, categoryId: '', accountId: 'maybank:savings:1234' });
    await saveCommitment({ name: 'Bil letrik', amountSen: null, categoryId: '', accountId: 'maybank:savings:1234' });
    const c = await startCycle({ startDate: '2026-10-23', salarySen: 500_000, cashSen: 565_000 });
    await tickItem(c, sewa.id, 150_000);
    expect((await listCycles())[0].ticks).toHaveLength(1);
    const before = await exportAll();
    const text = await buildBackupText();
    await deleteAll();
    await applyImport(await parseBackup(text), 'replace');
    expect(await exportAll()).toEqual(before);
  });

  it('encrypted backup needs the right passphrase', async () => {
    await importStatement(parseLines(maybankSavingsLines));
    const text = await buildBackupText('rahsia');
    expect(text).not.toContain('SYARIKAT');
    await expect(parseBackup(text)).rejects.toBeInstanceOf(NeedsPassphrase);
    await expect(parseBackup(text, 'salah')).rejects.toBeInstanceOf(NeedsPassphrase);
    expect((await parseBackup(text, 'rahsia')).data.txns).toHaveLength(3);
  });

  it('import auto-categorises and refuses the same statement twice', async () => {
    const r = await importStatement(parseLines(ambankCardLines));
    expect(r.count).toBe(4);
    await expect(importStatement(parseLines(ambankCardLines))).rejects.toThrow(/dah import/);
    const cats = (await listTxns()).map((t) => [t.merchant, t.catSource]);
    expect(cats).toContainEqual(['GIANT HYPER SHAH ALAM', 'rule']);
  });

  it('migrates a v1 backup: keperluan categories become tolak zakat', async () => {
    const v1 = {
      app: 'duit-check',
      schemaVersion: 1,
      exportedAt: '',
      data: {
        accounts: [],
        statements: [],
        txns: [],
        rules: [],
        categories: [
          { id: 'a', name: 'Bil', emoji: '', bucket: 'keperluan', order: 0, createdAt: 0, updatedAt: 0 },
          { id: 'b', name: 'Fun', emoji: '', bucket: 'kehendak', order: 1, createdAt: 0, updatedAt: 0 },
        ],
      },
    };
    const f = await parseBackup(JSON.stringify(v1));
    expect(f.data.categories.map((c) => c.zakatDeduct)).toEqual([true, false]);
  });

  it('v3 backup: broad Shopee/Setel rules are narrowed', async () => {
    const v3 = { app: 'duit-check', schemaVersion: 3, exportedAt: '', data: { accounts: [], statements: [], txns: [], categories: [], commitments: [], cycles: [], rules: [{ id: 'r', keyword: 'SETEL', categoryId: 'c', createdAt: 0, updatedAt: 0 }, { id: 'q', keyword: 'TNB', categoryId: 'c', createdAt: 0, updatedAt: 0 }] } };
    expect((await parseBackup(JSON.stringify(v3))).data.rules.map((r) => r.keyword)).toEqual(['SETEL FUEL', 'TNB']);
  });

  it('saveCategory never marks pendapatan as a deduction', async () => {
    const c = await saveCategory({ name: 'X', emoji: '', bucket: 'pendapatan', zakatDeduct: true });
    expect(c.zakatDeduct).toBe(false);
    expect((await saveCategory({ name: 'Mak ayah', emoji: '', bucket: 'kehendak', zakatDeduct: true })).zakatDeduct).toBe(true);
  });

  it('alert entries are replaced by the matching statement row, keeping your category', async () => {
    await importStatement(parseLines(maybankSavingsLines)); // creates the savings account
    await deleteStatement((await listStatements())[0].id);
    const alerts = parseAlerts('Transaction History\n1 Oct 2026\nFPX SYARIKAT AIR *\n-RM 100.00', await listAccounts());
    expect(alerts.accountId).toBe('maybank:savings:1234');
    const ids = await saveAlerts(alerts.items, alerts.accountId);
    expect(await saveAlerts(alerts.items, alerts.accountId)).toEqual([]); // same screenshot twice -> skipped
    const keluarga = (await listCategories()).find((c) => c.name === 'Keluarga')!;
    await setCategory(ids[0], keluarga.id);

    const r = await importStatement(parseLines(maybankSavingsLines));
    expect(r.matched).toBe(1);
    const txns = await listTxns();
    expect(txns.filter(isPending)).toHaveLength(0);
    expect(txns.find((t) => t.amountSen === -10000)).toMatchObject({ categoryId: keluarga.id, catSource: 'manual' });
  });

  it('an alert txn can move to another account; a statement txn cannot', async () => {
    await importStatement(parseLines(maybankSavingsLines));
    await importStatement(parseLines(ambankCardLines));
    const a = parseAlerts('Transaction History\n2 Nov 2026\nFPX KEDAI *\n-RM 9.00', await listAccounts());
    const [id] = await saveAlerts(a.items, a.accountId);
    const before = (await listTxns()).find((t) => t.id === id)!;
    await moveAlertTxn(before, 'ambank:credit_card:1111');
    expect((await listTxns()).find((t) => t.id === id)!.accountId).toBe('ambank:credit_card:1111');
    const real = (await listTxns()).find((t) => !isPending(t))!;
    await moveAlertTxn(real, 'ambank:credit_card:1111');
    expect((await listTxns()).find((t) => t.id === real.id)!.accountId).toBe(real.accountId);
  });

  it('a tick linked to a ⏳ txn follows it to the statement row, and the txn gets the commitment category', async () => {
    await importStatement(parseLines(maybankSavingsLines));
    await deleteStatement((await listStatements())[0].id);
    const a = parseAlerts('Transaction History\n1 Oct 2026\nFPX SYARIKAT AIR *\n-RM 100.00', await listAccounts());
    const [id] = await saveAlerts(a.items, a.accountId);
    const bil = (await listCategories()).find((c) => c.name.startsWith('Bil'))!;
    const air = await saveCommitment({ name: 'Bil air', amountSen: null, categoryId: bil.id, accountId: a.accountId });
    const c = await startCycle({ startDate: '2026-09-25', salarySen: 0, cashSen: 100_000 });
    await tickItem(c, air.id, null, (await listTxns()).find((t) => t.id === id)!, bil.id);
    expect((await listTxns()).find((t) => t.id === id)).toMatchObject({ categoryId: bil.id, catSource: 'manual' });
    await importStatement(parseLines(maybankSavingsLines));
    const real = (await listTxns()).find((t) => t.amountSen === -10000 && !isPending(t))!;
    expect((await listCycles())[0].ticks[0]).toMatchObject({ itemId: air.id, amountSen: 10000, txnId: real.id });
    expect(real).toMatchObject({ categoryId: bil.id, catSource: 'manual' });
  });

  it('undo removes saved alerts', async () => {
    await importStatement(parseLines(maybankSavingsLines));
    const a = parseAlerts('Transaction History\n2 Nov 2026\nFPX KEDAI *\n-RM 9.00', await listAccounts());
    const ids = await saveAlerts(a.items, a.accountId);
    await undoAlerts(ids);
    expect((await listTxns()).filter(isPending)).toHaveLength(0);
  });

  it('imports only the ticked accounts, remembers the skipped one, and still catches the duplicate', async () => {
    const full = parseLines(ambankCardLines);
    const r = await importStatement(full, new Set(['ambank:credit_card:1111']));
    expect(r.count).toBe(2);
    const accs = await listAccounts();
    expect(accs.map((a) => a.id)).toEqual(['ambank:credit_card:1111']);
    expect(await getIgnored()).toEqual(['ambank:credit_card:2222']);
    await expect(importStatement(full)).rejects.toThrow(/dah import/);
    expect((await listStatements())[0]).toMatchObject({ accountIds: ['ambank:credit_card:1111'], closings: { 'ambank:credit_card:1111': 19_800 } });
  });

  it('removing an account deletes its txns, trims shared statements, unlinks supp cards, and ignores it next time', async () => {
    await importStatement(parseLines(ambankCardLines));
    const r = await removeAccount('ambank:credit_card:1111');
    expect(r).toEqual({ txns: 2, statements: 0 });
    expect((await listTxns()).every((t) => t.accountId === 'ambank:credit_card:2222')).toBe(true);
    expect((await listAccounts())[0]).toMatchObject({ id: 'ambank:credit_card:2222', parentId: null });
    expect((await listStatements())[0].accountIds).toEqual(['ambank:credit_card:2222']);
    expect(await getIgnored()).toEqual(['ambank:credit_card:1111']);
    await removeAccount('ambank:credit_card:2222');
    expect(await listStatements()).toEqual([]);
  });

  it('rejects other apps', async () => {
    await expect(parseBackup(JSON.stringify({ app: 'bila-last', schemaVersion: 1, data: {} }))).rejects.toThrow(/bukan backup/);
  });
});
