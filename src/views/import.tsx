import { useState } from 'preact/hooks';
import { importStatement, isDuplicate } from '../actions';
import { deleteStatement, getIgnored, listStatements } from '../db';
import { rm } from '../money';
import { parseLines } from '../parse';
import { PasswordNeeded, pdfToLines } from '../parse/pdf';
import type { ParsedStatement } from '../parse/types';
import { Header, HelpLink, Toast, useAsync, usePref } from '../ui';
import { AlertImport } from './alerts';
import { Icon } from '../icons';

interface Item {
  name: string;
  buf: ArrayBuffer;
  parsed?: ParsedStatement;
  dup?: boolean;
  error?: string;
  needsPass?: boolean;
  done?: string;
  /** account keys ticked for import */
  keep?: Set<string>;
}

async function load(name: string, buf: ArrayBuffer, password?: string): Promise<Item> {
  try {
    const parsed = parseLines(await pdfToLines(buf.slice(0), password));
    const ignored = new Set(await getIgnored());
    return { name, buf, parsed, dup: await isDuplicate(parsed), keep: new Set(parsed.accounts.map((a) => a.key).filter((k) => !ignored.has(k))) };
  } catch (e) {
    return { name, buf, error: (e as Error).message, needsPass: e instanceof PasswordNeeded };
  }
}

export function Import() {
  const [tab, setTab] = usePref<'pdf' | 'alert'>('importTab', 'pdf');
  return (
    <main>
      <Header title="Import" action={<HelpLink section={tab === 'alert' ? 'alert' : 'import'} />} />
      <div class="seg" role="tablist" aria-label="Jenis import">
        <button role="tab" aria-selected={tab === 'pdf'} class={tab === 'pdf' ? 'on' : ''} onClick={() => setTab('pdf')}>
          <Icon name="file-pdf" /> Statement PDF
        </button>
        <button role="tab" aria-selected={tab === 'alert'} class={tab === 'alert' ? 'on' : ''} onClick={() => setTab('alert')}>
          <Icon name="device-mobile" /> MAE
        </button>
      </div>
      {tab === 'pdf' ? <PdfImport /> : <AlertImport />}
    </main>
  );
}

function PdfImport() {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [stmts, reload] = useAsync(listStatements);

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const out: Item[] = [];
    for (const f of [...files]) out.push(await load(f.name, await f.arrayBuffer()));
    // Same statement picked twice in one go (e.g. re-downloaded copy)
    const seen = new Set<string>();
    for (const it of out) {
      const k = it.parsed && `${it.parsed.parserId}|${it.parsed.statementDate}|${it.parsed.accounts.map((a) => a.key).join()}`;
      if (k && seen.has(k)) it.dup = true;
      if (k) seen.add(k);
    }
    setItems(out);
    setBusy(false);
  };

  const update = (i: number, it: Item) => setItems((xs) => xs.map((x, j) => (j === i ? it : x)));

  const doImport = async (i: number) => {
    const it = items[i];
    if (!it.parsed) return;
    try {
      const r = await importStatement(it.parsed, it.keep);
      update(i, { ...it, done: `${r.count} transaksi masuk, ${r.categorised} dah auto-kategori${r.matched ? `, ${r.matched} transaksi sementara diganti` : ''}` });
      reload();
    } catch (e) {
      update(i, { ...it, error: (e as Error).message });
    }
  };

  return (
    <>
      <label class="drop">
        <input type="file" accept="application/pdf,.pdf" multiple onChange={(e) => pick((e.target as HTMLInputElement).files)} />
        <span>
          <Icon name="file-pdf" class="lg brand" /> {busy ? 'Tengah baca PDF…' : 'Pilih PDF statement (boleh banyak sekali)'}
        </span>
        <small class="muted">Maybank simpanan/semasa, Maybank kad kredit, AmBank kad kredit. Semua proses dalam phone ni, x upload mana2.</small>
      </label>

      {items.map((it, i) => (
        <div class="card" key={i}>
          <p class="muted small ellipsis">{it.name}</p>
          {it.needsPass && <PassRetry error={it.error!} onTry={async (p) => update(i, await load(it.name, it.buf, p))} />}
          {it.error && !it.needsPass && (
            <p class="warn">
              <Icon name="warning" /> {it.error}
            </p>
          )}
          {it.parsed && (
            <>
              <h3>{it.parsed.label}</h3>
              <p class="small">
                Tarikh penyata {it.parsed.statementDate} · {it.parsed.txns.length} transaksi
              </p>
              <ul class="checks">
                {it.parsed.checks.map((c) => {
                  const a = it.parsed!.accounts.find((x) => x.key === c.accountKey);
                  const on = !!it.keep?.has(c.accountKey);
                  const n = it.parsed!.txns.filter((t) => t.accountKey === c.accountKey).length;
                  return (
                    <li key={c.accountKey}>
                      <label class={`check ${on ? '' : 'off'}`}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!!it.done || it.dup}
                          onChange={() => {
                            const keep = new Set(it.keep);
                            if (on) keep.delete(c.accountKey);
                            else keep.add(c.accountKey);
                            update(i, { ...it, keep });
                          }}
                        />
                        <span>
                          <b>
                            {a?.product}
                            {a?.holderRole === 'S' ? ' (supp)' : ''} ·{c.accountKey.slice(-4)}
                          </b>{' '}
                          <small class="muted">{n} transaksi</small>
                          <br />
                          {c.ok ? <Icon name="check-circle" class="ok" label="Baki match" /> : <Icon name="x-circle" class="bad" label="Baki x match" />} baki {rm(c.openingSen)} → {rm(c.closingSen)}
                          {!c.ok && <span class="warn"> (kira: {rm(c.computedSen)}, beza {rm(c.computedSen - c.closingSen)})</span>}
                          {!on && <small class="muted"> · x diimport</small>}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {it.parsed.accounts.length > 1 && !it.done && !it.dup && <p class="muted small">Untick akaun yg kau x guna — pilihan ni diingat utk import akan datang.</p>}
              {it.done ? (
                <p>
                  <Icon name="check-circle" class="ok" /> {it.done}
                </p>
              ) : it.dup ? (
                <p class="warn">Statement ni dah ada. Skip.</p>
              ) : (
                <button class="btn primary block" disabled={!it.keep?.size} onClick={() => doImport(i)}>
                  {it.parsed.checks.every((c) => c.ok) ? 'Import' : 'Baki x match — import juga?'}
                </button>
              )}
            </>
          )}
        </div>
      ))}

      <h2 class="section">Dah import</h2>
      <ul class="list">
        {stmts?.map((s) => (
          <li key={s.id} class="row between">
            <span>
              {s.reconciled ? <Icon name="check-circle" class="ok" label="Baki match" /> : <Icon name="x-circle" class="bad" label="Baki x match" />} {s.label}
              <br />
              <small class="muted">
                {s.statementDate} · {s.txnCount} transaksi
              </small>
            </span>
            <button
              class="icon-btn"
              aria-label="Delete statement"
              onClick={async () => {
                if (!confirm(`Delete statement ${s.label} (${s.statementDate}) dan semua transaksi dia?`)) return;
                await deleteStatement(s.id);
                reload();
                setToast('Statement dibuang');
              }}
            >
              <Icon name="trash" />
            </button>
          </li>
        ))}
      </ul>
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </>
  );
}

function PassRetry(props: { error: string; onTry: (p: string) => void }) {
  const [p, setP] = useState('');
  return (
    <div class="row gap">
      <input type="password" placeholder={props.error} value={p} onInput={(e) => setP((e.target as HTMLInputElement).value)} />
      <button class="btn" onClick={() => props.onTry(p)}>
        Buka
      </button>
    </div>
  );
}
