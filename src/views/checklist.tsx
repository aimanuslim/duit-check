import { useState } from 'preact/hooks';
import { tickItem } from '../actions';
import type { ChecklistItem } from '../cycle';
import { deleteCommitment, getMeta, isPending, saveCommitment, setMeta, type Commitment, type Txn } from '../db';
import { installmentStatus, suggestInstallments, type InstallmentSuggestion } from '../installment';
import { ESTIMATE_WINDOW, estimateCommitment, paymentCandidates, type Candidate } from '../cycle';
import { parseInput, rm } from '../money';
import { Header, HelpLink, Money, Sheet, Toast, catLabel, monthName, shortDate, useAsync, type AllData } from '../ui';
import { todayIso } from '../actions';

const monthLabel = (ym: string) => `${monthName(ym.slice(5, 7))} ${ym.slice(0, 4)}`;
import { useCycleData } from './cycle';

export function Checklist() {
  const x = useCycleData();
  const [edit, setEdit] = useState<Commitment | 'new' | null>(null);
  const [amountFor, setAmountFor] = useState<ChecklistItem | null>(null);
  const [toast, setToast] = useState('');
  const [dismissed, reloadDismissed] = useAsync(async () => (await getMeta<string[]>('dismissedInstallments')) ?? []);
  if (!x.ready || !dismissed) return null;
  const { d, cycle, state, commitments } = x;
  const items = state?.items ?? [];
  const paid = items.filter((i) => i.tick || i.coveredBy).length;
  const month = (cycle?.startDate ?? todayIso()).slice(0, 7);
  const suggestions = suggestInstallments(d.txns, d.accounts, commitments, dismissed, month, x.statements);
  const shown = new Set(items.map((i) => i.id));
  const offList = commitments.filter((c) => c.installment && c.amountSen && !shown.has(c.id) && cycle);
  const addSuggestion = async (s: InstallmentSuggestion) => {
    await saveCommitment({ name: s.name, amountSen: s.amountSen, keyword: s.keyword, installment: s.installment, categoryId: '', accountId: s.accountId });
    x.reload();
    setToast(`Ansuran ${s.name} ditambah`);
  };
  const dismiss = async (s: InstallmentSuggestion) => {
    await setMeta('dismissedInstallments', [...dismissed, s.key]);
    reloadDismissed();
  };

  const kwOf = (it: ChecklistItem) => commitments.find((c) => c.id === it.id)?.keyword ?? '';
  const toggle = async (it: ChecklistItem) => {
    if (!cycle) return;
    if (it.tick) await tickItem(cycle, it.id, null);
    else if (it.amountSen === null || it.estimated || paymentCandidates(it, cycle, d.txns, d.accounts, kwOf(it)).length) return setAmountFor(it);
    else await tickItem(cycle, it.id, it.amountSen);
    x.reload();
  };

  return (
    <main>
      <Header
        title="Checklist"
        back="/cycle"
        action={
          <>
            <button class="btn small primary" onClick={() => setEdit('new')}>
              + Komitmen
            </button>
            <HelpLink section="checklist" />
          </>
        }
      />
      {!cycle && (
        <p class="banner soft">
          Belum ada cycle. <a href="#/cycle">Mula cycle</a> bila gaji masuk, then tick kat sini.
        </p>
      )}
      {cycle && (
        <p class="muted small">
          Cycle {shortDate(cycle.startDate)} · {paid}/{items.length} dah bayar · belum: {rm(state!.unpaidSen)}
        </p>
      )}

      {suggestions.map((s) => (
        <div class="card suggest" key={s.key}>
          <p class="small">
            💡 Nampak ansuran dlm statement: <b>{s.name}</b> ({s.n}/{s.installment.months} dlm statement terakhir) · {rm(s.amountSen)}/bulan · {d.accMap.get(s.accountId)?.name}. Tamat {monthLabel(installmentStatus(s.installment, s.amountSen, month).endMonth)}.
          </p>
          <div class="row gap">
            <button class="btn small primary" onClick={() => addSuggestion(s)}>
              Tambah sbg ansuran
            </button>
            <button class="btn small ghost" onClick={() => dismiss(s)}>
              Abaikan
            </button>
          </div>
        </div>
      ))}

      <ul class="list checklist">
        {(cycle ? items : commitments.map((c) => ({ id: c.id, name: c.name, amountSen: c.amountSen, estimated: c.amountSen === null, estimate: null, inst: c.installment && c.amountSen ? installmentStatus(c.installment, c.amountSen, month) : null, categoryId: c.categoryId, accountId: c.accountId, fromCard: false, isBill: false, billDate: '', tick: null, matchedTxnId: null, coveredBy: null }))).map((it) => {
          const com = commitments.find((c) => c.id === it.id);
          return (
            <li key={it.id} class="row gap">
              <label class="check fill">
                <input type="checkbox" checked={!!it.tick || !!it.coveredBy} disabled={!cycle || !!it.coveredBy} onChange={() => toggle(it)} aria-label={`Dah bayar ${it.name}`} />
                <span class="grow">
                  <span class="row between">
                    <b class={it.tick ? 'done' : ''}>{it.name}</b>
                    <span class="money">{it.tick ? rm(it.tick.amountSen) : it.amountSen === null ? '—' : `${it.estimated ? '~' : ''}${rm(it.amountSen)}`}</span>
                  </span>
                  <small class="muted">
                    {it.isBill ? `Statement ${shortDate(it.billDate)}${it.amountSen === null ? ' · amaun x tahu, isi masa tick' : ''}` : `${d.accMap.get(it.accountId)?.name ?? 'akaun?'} · ${catLabel(d.catMap.get(it.categoryId))}`}
                  </small>
                  {it.inst && (
                    <small class="muted">
                      Ansuran {it.inst.n}/{it.inst.months} · tamat {monthLabel(it.inst.endMonth)} · baki {rm(it.inst.remainingAfterSen)} lepas ni
                      {it.inst.n === it.inst.months && ' · 🎉 bulan terakhir'}
                    </small>
                  )}
                  {!it.tick && it.estimated && (
                    <small class="muted">
                      {it.estimate
                        ? `~ tertinggi ${it.estimate.months} ${it.estimate.source === 'txns' ? 'bulan' : 'cycle'} lepas · purata ${rm(it.estimate.avgSen)} · isi amaun sebenar masa tick`
                        : 'Amaun berubah — isi masa tick'}
                    </small>
                  )}
                  {it.coveredBy && <small class="status">✅ Termasuk dlm {items.find((b) => b.id === it.coveredBy!.billItemId)?.name ?? 'bil kad'} (statement {shortDate(it.coveredBy.statementDate)}) — x dikira 2 kali</small>}
                  {it.tick && (
                    <small class="status">
                      {(() => {
                        const t = it.matchedTxnId ? d.txns.find((x) => x.id === it.matchedTxnId) : null;
                        if (t) return `✅ Dibayar · ${t.merchant || t.description} ${rm(t.amountSen)} · ${shortDate(t.date)}${it.tick!.txnId ? '' : ' (padan auto)'}`;
                        return `✅ Dah tick ${it.fromCard ? '(masuk bil kad)' : '(transaksi belum masuk)'}`;
                      })()}
                    </small>
                  )}
                </span>
              </label>
              {com && (
                <button class="icon-btn" aria-label={`Edit ${it.name}`} onClick={() => setEdit(com)}>
                  ✎
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {offList.length > 0 && (
        <details>
          <summary class="small muted">Ansuran x aktif cycle ni ({offList.length})</summary>
          <ul class="list">
            {offList.map((c) => {
              const st = installmentStatus(c.installment!, c.amountSen!, month);
              return (
                <li key={c.id} class="row between">
                  <span>
                    {c.name}
                    <br />
                    <small class="muted">
                      {st.state === 'ended' ? `Tamat ${monthLabel(st.endMonth)}` : `Mula ${monthLabel(c.installment!.startMonth)}`} · {rm(c.amountSen!)} × {c.installment!.months}
                    </small>
                  </span>
                  <button class="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => setEdit(c)}>
                    ✎
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {!items.length && !commitments.length && <p class="muted small">Tambah komitmen bulanan kau: sewa, PTPTN, ASB, takaful, duit mak ayah… Bil kad muncul auto dari statement.</p>}

      {edit && <CommitmentSheet d={d} com={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={(m) => (setEdit(null), x.reload(), setToast(m))} />}
      {amountFor && cycle && (
        <TickSheet
          item={amountFor}
          d={d}
          candidates={paymentCandidates(amountFor, cycle, d.txns, d.accounts, kwOf(amountFor))}
          onClose={() => setAmountFor(null)}
          onSave={async (sen, txn) => {
            await tickItem(cycle, amountFor.id, sen, txn, amountFor.isBill ? 'pindahan' : amountFor.categoryId);
            setAmountFor(null);
            x.reload();
            if (txn) setToast('Ditick & dipautkan dgn transaksi');
          }}
        />
      )}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </main>
  );
}

const val = (e: Event) => (e.target as HTMLInputElement).value;

function CommitmentSheet(props: { d: AllData; com: Commitment | null; onClose: () => void; onDone: (m: string) => void }) {
  const c = props.com;
  const [name, setName] = useState(c?.name ?? '');
  const [amount, setAmount] = useState(c?.amountSen ? String(c.amountSen / 100) : '');
  const [cat, setCat] = useState(c?.categoryId ?? '');
  const [keyword, setKeyword] = useState(c?.keyword ?? '');
  const [isInst, setIsInst] = useState(!!c?.installment);
  const [startMonth, setStartMonth] = useState(c?.installment?.startMonth ?? todayIso().slice(0, 7));
  const [months, setMonths] = useState(c?.installment ? String(c.installment.months) : '12');
  const [acc, setAcc] = useState(c?.accountId ?? props.d.accounts.find((a) => a.kind === 'savings' || a.kind === 'current')?.id ?? props.d.accounts[0]?.id ?? '');
  const sen = parseInput(amount);
  return (
    <Sheet title={c ? 'Edit komitmen' : 'Komitmen baru'} onClose={props.onClose}>
      <div class="form">
        <label class="field">
          <span>Nama</span>
          <input value={name} onInput={(e) => setName(val(e))} placeholder="cth Sewa rumah" />
        </label>
        <label class="check">
          <input type="checkbox" checked={isInst} onChange={(e) => setIsInst((e.target as HTMLInputElement).checked)} />
          <span>
            Ini <b>ansuran</b> (tamat lepas beberapa bulan)
          </span>
        </label>
        {isInst && (
          <div class="row gap">
            <label class="field grow">
              <span>Bayaran pertama</span>
              <input type="month" value={startMonth} onInput={(e) => setStartMonth(val(e))} />
            </label>
            <label class="field narrow">
              <span>Berapa bulan</span>
              <input inputMode="numeric" value={months} onInput={(e) => setMonths(val(e))} />
            </label>
          </div>
        )}
        <label class="field">
          <span>{isInst ? 'Amaun sebulan (RM)' : 'Amaun setiap cycle (RM, optional)'}</span>
          <input inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} placeholder="kosong = berubah2" aria-describedby="amt-help" />
          {!isInst && <small id="amt-help" class="muted">Kosongkan utk bil yg berubah (cth letrik, air). App khaskan amaun <b>tertinggi {ESTIMATE_WINDOW} bulan lepas</b>, dan tanya amaun sebenar masa kau tick.</small>}
        </label>
        {!isInst && amount.trim() === '' && <KeywordField d={props.d} keyword={keyword} setKeyword={setKeyword} id={c?.id ?? ''} />}
        <label class="field">
          <span>Bayar dari</span>
          <select value={acc} onChange={(e) => setAcc(val(e))}>
            {props.d.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {isInst && <small class="muted">Ansuran kat kad (EPP, cth XIAOMI 11th/12)? Pilih <b>kad tu</b> — dia masuk bil kad, x tolak cash 2 kali. Atome / AEON yg kau bayar dari Savers → pilih Savers.</small>}
        <label class="field">
          <span>Kategori</span>
          <select value={cat} onChange={(e) => setCat(val(e))}>
            <option value="">— takde —</option>
            {props.d.cats.map((k) => (
              <option key={k.id} value={k.id}>
                {catLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <button
          class="btn primary block"
          disabled={!name.trim() || (amount.trim() !== '' && !(sen > 0)) || !acc || (isInst && (!(sen > 0) || !/^\d{4}-\d{2}$/.test(startMonth) || !(Number(months) >= 1)))}
          onClick={async () => {
            await saveCommitment({
              id: c?.id,
              name,
              amountSen: amount.trim() === '' ? null : sen,
              keyword: isInst ? keyword || name : keyword,
              installment: isInst ? { startMonth, months: Math.round(Number(months)) } : undefined,
              categoryId: cat,
              accountId: acc,
            });
            props.onDone('Komitmen disimpan');
          }}
        >
          Simpan
        </button>
        {c && (
          <button
            class="btn danger-ghost block"
            onClick={async () => {
              if (!confirm(`Buang "${c.name}" dari checklist?`)) return;
              await deleteCommitment(c.id);
              props.onDone('Komitmen dibuang');
            }}
          >
            Buang
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** Tick a commitment: pick the txn that paid it (best guesses first), or just tick with an amount. */
function TickSheet(props: { item: ChecklistItem; d: AllData; candidates: Candidate[]; onClose: () => void; onSave: (sen: number | null, txn?: Txn) => void }) {
  const [amount, setAmount] = useState(props.item.amountSen ? String(props.item.amountSen / 100) : '');
  const sen = parseInput(amount);
  return (
    <Sheet title={props.item.name} onClose={props.onClose}>
      <div class="form">
        {props.candidates.length > 0 && (
          <>
            <p class="small">Transaksi mana satu bayaran ni? Tap utk tick & pautkan:</p>
            <ul class="list">
              {props.candidates.map(({ txn, reason }) => (
                <li key={txn.id} class="tap" onClick={() => props.onSave(null, txn)}>
                  <div class="row between">
                    <b class="ellipsis">
                      {isPending(txn) && '⏳ '}
                      {txn.merchant || txn.description}
                    </b>
                    <Money sen={txn.amountSen} />
                  </div>
                  <small class="muted">
                    {shortDate(txn.date)} · {props.d.accMap.get(txn.accountId)?.name}
                    {reason && ` · ${reason}`}
                  </small>
                </li>
              ))}
            </ul>
            <p class="muted small">X jumpa? Tampal screenshot MAE dulu (Import → 📱 MAE), atau tick je tanpa pautan:</p>
          </>
        )}
        <label class="field">
          <span>Berapa kau bayar (RM)?</span>
          <input class="big-input" inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} />
        </label>
        <button class={`btn block ${props.candidates.length ? 'ghost' : 'primary'}`} disabled={!(sen > 0)} onClick={() => props.onSave(sen)}>
          Tick je{props.candidates.length ? ' (tanpa pautan)' : ''}
        </button>
      </div>
    </Sheet>
  );
}

/** Keyword to find past payments in your transactions, with a live preview of the estimate. */
function KeywordField(props: { d: AllData; keyword: string; setKeyword: (v: string) => void; id: string }) {
  const est = props.keyword.trim().length >= 2 ? estimateCommitment({ id: props.id, keyword: props.keyword }, props.d.txns, [], { id: '', startDate: '9999-12-31' }) : null;
  return (
    <label class="field">
      <span>Keyword dlm transaksi (optional)</span>
      <input value={props.keyword} onInput={(e) => props.setKeyword(val(e))} placeholder="cth TNB" aria-describedby="kw-help" />
      <small id="kw-help" class={est || props.keyword.trim().length < 2 ? 'muted' : 'warn'}>
        {props.keyword.trim().length < 2
          ? 'App cari bayaran lepas dlm transaksi kau guna perkataan ni. Kosong = guna amaun yg kau tick cycle2 lepas.'
          : est
            ? `Jumpa ${est.months} bulan · tertinggi ${rm(est.maxSen)} · purata ${rm(est.avgSen)}`
            : 'Takde transaksi jumpa dgn keyword ni.'}
      </small>
    </label>
  );
}
