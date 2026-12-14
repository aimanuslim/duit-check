import { useState } from 'preact/hooks';
import { alertTxnId, saveAlerts, undoAlerts } from '../actions';
import { alreadyInStatement, parseAlerts, type AlertTxn } from '../alerts';
import { isPending } from '../db';
import { Money, Toast, shortDate, useData } from '../ui';
import { Icon } from '../icons';

interface Row extends AlertTxn {
  on: boolean;
}

/** Paste OCR text of a MAE "Transaction History" screenshot -> review -> save as provisional (⏳) txns. */
export function AlertImport() {
  const [d, reload] = useData();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [acc, setAcc] = useState('');
  const [unknown, setUnknown] = useState<string[]>([]);
  const [base, setBase] = useState('');
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<{ text: string; undo?: string[] } | null>(null);
  if (!d) return null;

  const savedIds = new Set(d.txns.filter(isPending).map((t) => t.id));
  const pendingCount = savedIds.size;
  const statusOf = (r: Row) => (savedIds.has(alertTxnId(acc, r.key)) ? 'saved' : alreadyInStatement(r, acc, d.txns) ? 'statement' : 'new');

  const read = (src: string) => {
    setErr('');
    const r = parseAlerts(src, d.accounts);
    const account = acc || r.accountId;
    setAcc(account);
    setBase(r.baseDate);
    setUnknown(r.unknown);
    setRows(r.items.map((i) => ({ ...i, on: !savedIds.has(alertTxnId(account, i.key)) && !alreadyInStatement(i, account, d.txns) })));
    if (!r.items.length) setErr('Takde transaksi jumpa. Pastikan screenshot dari MAE → akaun → Transaction History, dan Shortcut copy teks dia.');
  };

  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setText(t);
      read(t);
    } catch {
      setErr('Browser x bagi baca clipboard. Tekan lama dalam kotak bawah → Paste, then tekan "Baca".');
    }
  };

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const chosen = rows?.filter((r) => r.on && statusOf(r) !== 'saved') ?? [];

  const save = async () => {
    const ids = await saveAlerts(chosen, acc);
    setRows(null);
    setText('');
    reload();
    setToast({ text: `${ids.length} transaksi sementara disimpan`, undo: ids });
  };

  if (!d.accounts.length)
    return (
      <div class="card">
        <p>Import sekurang-kurangnya satu statement PDF dulu, supaya app kenal akaun kau sebelum baca screenshot MAE.</p>
      </div>
    );

  return (
    <>
      <div class="card form">
        <p class="small muted">
          MAE → pilih akaun → <b>Transaction History</b> → screenshot → Share → Shortcut <b>Duit Check alert</b> → buka app → tekan butang bawah. <a href="/panduan.html#alert">Cara setup</a>
        </p>
        <button class="btn primary block" onClick={paste}>
          <Icon name="clipboard-text" /> Tampal dari clipboard
        </button>
        <details>
          <summary class="small muted">Atau paste / edit teks sendiri</summary>
          <textarea rows={6} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} aria-label="Teks screenshot" />
          <button class="btn block" disabled={!text.trim()} onClick={() => read(text)}>
            Baca
          </button>
        </details>
        {err && (
          <p class="warn" role="alert">
            <Icon name="warning" class="warn" /> {err}
          </p>
        )}
      </div>

      {pendingCount > 0 && !rows && (
        <a class="banner soft" href="#/txns?src=pending">
          <span>
            <Icon name="hourglass-medium" /> {pendingCount} transaksi sementara menunggu statement. Tengok →
          </span>
        </a>
      )}

      {rows && rows.length > 0 && (
        <div class="card form">
          <div class="row between">
            <h3>{rows.length} transaksi jumpa</h3>
            <small class="muted">screenshot {shortDate(base)}</small>
          </div>
          <label class="field">
            <span>Screenshot ni dari akaun</span>
            <select value={acc} onChange={(e) => setAcc((e.target as HTMLSelectElement).value)}>
              {d.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <ul class="list alerts">
            {rows.map((r, i) => {
              const st = statusOf(r);
              return (
                <li key={r.key} class={st === 'saved' ? 'dim' : ''}>
                  <label class="check">
                    <input type="checkbox" checked={r.on && st !== 'saved'} disabled={st === 'saved'} onChange={(e) => set(i, { on: (e.target as HTMLInputElement).checked })} aria-label={`Simpan ${r.merchant}`} />
                    <span class="grow">
                      <span class="row between">
                        <b>{r.merchant}</b>
                        <Money sen={r.amountSen} />
                      </span>
                      <small class="muted">{r.description}</small>
                      <span class="status">
                        {st === 'saved' ? (
                          <>
                            <Icon name="arrows-clockwise" /> Dah disimpan sebelum ni
                          </>
                        ) : st === 'statement' ? (
                          <>
                            <Icon name="file-pdf" /> Dah ada dlm statement — x ditick
                          </>
                        ) : r.dateGuessed ? (
                          <>
                            <Icon name="question" class="warn" /> Tarikh agak — semak
                          </>
                        ) : (
                          <>
                            <Icon name="check-circle" class="ok" /> Sedia
                          </>
                        )}
                      </span>
                    </span>
                  </label>
                  {st !== 'saved' && (
                    <label class="field">
                      <span>Tarikh{r.dateGuessed ? ' (agak2: baris ni atas header pertama)' : ''}</span>
                      <input type="date" value={r.date} onInput={(e) => set(i, { date: (e.target as HTMLInputElement).value, dateGuessed: false })} />
                    </label>
                  )}
                </li>
              );
            })}
          </ul>
          {unknown.length > 0 && (
            <details>
              <summary class="small warn">
                <Icon name="warning" /> {unknown.length} baris x dapat dipadankan dgn amaun
              </summary>
              {unknown.map((u, i) => (
                <p class="small muted raw" key={i}>
                  {u}
                </p>
              ))}
            </details>
          )}
          <button class="btn primary block" disabled={!chosen.length || !acc} onClick={save}>
            Simpan {chosen.length} transaksi sementara
          </button>
          <p class="small muted">⏳ Sementara = dikira dalam Overview, Cycle & Zakat sekarang, dan diganti auto bila statement PDF bulan tu diimport (kategori yg kau set kekal).</p>
        </div>
      )}
      {toast && (
        <Toast
          text={toast.text}
          action={
            toast.undo
              ? {
                  label: 'Undo',
                  run: async () => {
                    await undoAlerts(toast.undo!);
                    reload();
                    setToast({ text: 'Dibatalkan' });
                  },
                }
              : undefined
          }
          onDone={() => setToast(null)}
        />
      )}
    </>
  );
}
