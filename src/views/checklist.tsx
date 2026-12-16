import { useState } from 'preact/hooks';
import { rejectAutoMatch, tickItem } from '../actions';
import type { ChecklistItem, TickVia } from '../cycle';
import { deleteCommitment, getMeta, isPending, saveCommitment, setMeta, type Commitment, type Txn } from '../db';
import { addMonths, baseline, calendarN, installmentProgress, suggestInstallments, type InstallmentSuggestion } from '../installment';
import { ESTIMATE_WINDOW, VIA_LABEL, estimateCommitment, paymentCandidates, type Candidate } from '../cycle';
import { parseInput, rm } from '../money';
import { Header, HelpLink, Money, Sheet, Toast, catLabel, monthName, shortDate, useAsync, type AllData } from '../ui';
import { todayIso } from '../actions';

const monthLabel = (ym: string) => `${monthName(ym.slice(5, 7))} ${ym.slice(0, 4)}`;
import { useCycleData } from './cycle';
import { Icon } from '../icons';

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
    setToast(s.kind === 'bnpl' ? `${s.name} ditambah (amaun berubah)` : `Ansuran ${s.name} ditambah`);
  };
  const dismiss = async (s: InstallmentSuggestion) => {
    await setMeta('dismissedInstallments', [...dismissed, s.key]);
    reloadDismissed();
  };

  const kwOf = (it: ChecklistItem) => commitments.find((c) => c.id === it.id)?.keyword ?? '';
  // Ticking always asks how it was paid (method can change month to month); unticking is one tap.
  const toggle = async (it: ChecklistItem) => {
    if (!cycle) return;
    if (!it.tick) return setAmountFor(it);
    await tickItem(cycle, it.id, null);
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
            {s.kind === 'bnpl' ? (
              <>
                <Icon name="lightbulb" class="brand" /> Nampak bayaran <b>{s.name}</b>. Satu repayment boleh cover banyak pembelian, so track sbg <b>satu komitmen amaun berubah</b> (keyword <code>{s.keyword}</code>), bukan satu ansuran setiap pembelian.
              </>
            ) : (
              <>
                <Icon name="lightbulb" class="brand" /> Nampak ansuran dlm statement: <b>{s.name}</b> ({s.n}/{s.installment!.months} dlm statement terakhir) · {rm(s.amountSen!)}/bulan · {d.accMap.get(s.accountId)?.name}. Tamat {monthLabel(addMonths(s.installment!.startMonth, s.installment!.months - 1))}.
              </>
            )}
          </p>
          <div class="row gap">
            <button class="btn small primary" onClick={() => addSuggestion(s)}>
              {s.kind === 'bnpl' ? 'Tambah sbg komitmen' : 'Tambah sbg ansuran'}
            </button>
            <button class="btn small ghost" onClick={() => dismiss(s)}>
              Abaikan
            </button>
          </div>
        </div>
      ))}

      <ul class="list checklist">
        {(cycle ? items : commitments.map((c) => ({ id: c.id, name: c.name, amountSen: c.amountSen, estimated: c.amountSen === null, estimate: null, inst: null, categoryId: c.categoryId, accountId: c.accountId, fromCard: false, isBill: false, billDate: '', tick: null, matchedTxnId: null, coveredBy: null, via: null }))).map((it) => {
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
                      Ansuran · dah bayar {it.inst.paid}/{it.inst.months} · tamat {monthLabel(it.inst.endMonth)} · baki {rm(it.inst.remainingAfterSen)} lepas ni
                      {it.inst.late > 0 && (
                        <b class="warn">
                          {' · '}
                          <Icon name="warning" /> lewat {it.inst.late} bulan
                        </b>
                      )}
                      {com?.installment?.settledMonth === month ? ' · settle bulan ni' : it.inst.paid + (it.inst.paidThisMonth ? 0 : 1) >= it.inst.months && ' · bayaran terakhir'}
                    </small>
                  )}
                  {!it.tick && it.estimated && (
                    <small class="muted">
                      {it.estimate
                        ? `~ tertinggi ${it.estimate.months} bulan lepas${it.estimate.source === 'txns' ? ' (keyword)' : ' (bayaran yg ditick)'} · purata ${rm(it.estimate.avgSen)} · isi amaun sebenar masa tick`
                        : 'Amaun berubah — isi masa tick'}
                    </small>
                  )}
                  {it.coveredBy && <small class="status"><Icon name="check-circle" /> Termasuk dlm {items.find((b) => b.id === it.coveredBy!.billItemId)?.name ?? 'bil kad'} (statement {shortDate(it.coveredBy.statementDate)}) — x dikira 2 kali</small>}
                  {it.tick && (
                    <small class="status">
                      <Icon name="check-circle" />{' '}
                      {(() => {
                        const t = it.matchedTxnId ? d.txns.find((x) => x.id === it.matchedTxnId) : null;
                        if (t)
                          return (
                            <>
                              Dibayar · {t.merchant || t.description} {rm(t.amountSen)} · {shortDate(t.date)}
                              {!it.tick!.txnId && (
                                <>
                                  {' (padan auto) · '}
                                  <button
                                    class="link-btn"
                                    onClick={async (e) => {
                                      e.preventDefault();
                                      await rejectAutoMatch(cycle!, it.id);
                                      x.reload();
                                      setToast('OK — tunggu transaksi baru masuk');
                                    }}
                                  >
                                    Bukan ni
                                  </button>
                                </>
                              )}
                            </>
                          );
                        return it.via === 'other' ? 'Dah tick · lain-lain (x ditolak lagi)' : it.via === 'card' ? 'Dah tick · kad (masuk bil kad depan)' : 'Dah tick · Savers (transaksi belum masuk)';
                      })()}
                    </small>
                  )}
                </span>
              </label>
              {com && (
                <button class="icon-btn" aria-label={`Edit ${it.name}`} onClick={() => setEdit(com)}>
                  <Icon name="pencil-simple" />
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
              const st = installmentProgress(c, month, x.cycles, d.txns, d.accounts, x.statements)!;
              return (
                <li key={c.id} class="row between">
                  <span>
                    {c.name}
                    <br />
                    <small class="muted">
                      {st.state === 'settled' ? `Settle ${monthLabel(c.installment!.settledMonth!)}` : st.state === 'ended' ? `Selesai · ${st.paid}/${st.months} dibayar` : `Mula ${monthLabel(c.installment!.startMonth)}`} · {rm(c.amountSen!)} × {c.installment!.months}
                    </small>
                  </span>
                  <button class="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => setEdit(c)}>
                    <Icon name="pencil-simple" />
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {!items.length && !commitments.length && <p class="muted small">Tambah komitmen bulanan kau: sewa, PTPTN, ASB, takaful, duit mak ayah… Bil kad muncul auto dari statement.</p>}

      {edit && <CommitmentSheet d={d} com={edit === 'new' ? null : edit} month={month} onClose={() => setEdit(null)} onDone={(m) => (setEdit(null), x.reload(), setToast(m))} />}
      {amountFor && cycle && (
        <TickSheet
          item={amountFor}
          d={d}
          candidates={paymentCandidates(amountFor, cycle, d.txns, d.accounts, kwOf(amountFor))}
          onClose={() => setAmountFor(null)}
          onSave={async (sen, txn, via) => {
            await tickItem(cycle, amountFor.id, sen, txn, amountFor.isBill ? 'pindahan' : amountFor.categoryId, via);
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

function CommitmentSheet(props: { d: AllData; com: Commitment | null; month: string; onClose: () => void; onDone: (m: string) => void }) {
  const c = props.com;
  const [name, setName] = useState(c?.name ?? '');
  const [amount, setAmount] = useState(c?.amountSen ? String(c.amountSen / 100) : '');
  const [cat, setCat] = useState(c?.categoryId ?? '');
  const [keyword, setKeyword] = useState(c?.keyword ?? '');
  const [isInst, setIsInst] = useState(!!c?.installment);
  const [startMonth, setStartMonth] = useState(c?.installment?.startMonth ?? todayIso().slice(0, 7));
  const [months, setMonths] = useState(c?.installment ? String(c.installment.months) : '12');
  // Payments already made before now (the app can't see older ones). Default: what the calendar says.
  const base = c?.installment ? baseline(c as Commitment & { installment: NonNullable<Commitment['installment']> }) : null;
  const calPaid = Math.min(Number(months) || 0, Math.max(0, calendarN({ startMonth }, props.month) - 1));
  const [paidText, setPaidText] = useState(base ? String(base.paidBefore) : '');
  const paidBefore = paidText.trim() === '' ? calPaid : Math.max(0, Math.round(Number(paidText) || 0));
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
        {isInst && (
          <label class="field">
            <span>Dah bayar berapa kali (sebelum bulan ni)</span>
            <input inputMode="numeric" value={paidText} onInput={(e) => setPaidText(val(e))} placeholder={String(calPaid)} aria-describedby="paid-help" />
            <small id="paid-help" class="muted">Kosong = ikut kalendar ({calPaid}). Lepas ni app kira sendiri dari tick & caj yg dia nampak.</small>
          </label>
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
        <small class="muted">Akaun biasa je — bulan yg kau bayar guna method lain, pilih masa tick. Caj ansuran dlm statement mana2 kad yg kau bayar cycle ni dikesan auto.</small>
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
              installment: isInst
                ? {
                    startMonth,
                    months: Math.round(Number(months)),
                    // keep the old baseline unless you changed it
                    ...(base && paidText === String(base.paidBefore) ? base : { paidBefore, asOfMonth: addMonths(props.month, -1) }),
                    ...(c?.installment?.settledMonth ? { settledMonth: c.installment.settledMonth } : {}),
                  }
                : undefined,
              categoryId: cat,
              accountId: acc,
            });
            props.onDone('Komitmen disimpan');
          }}
        >
          Simpan
        </button>
        {c?.installment && !c.installment.settledMonth && (
          <button
            class="btn ghost block"
            onClick={async () => {
              if (!confirm(`Settle awal "${c.name}"? Dia kekal dlm checklist cycle ni (tick dgn amaun langsai), lepas tu hilang.`)) return;
              await saveCommitment({ ...c, installment: { ...c.installment!, settledMonth: props.month } });
              props.onDone('Ditanda settle awal');
            }}
          >
            Settle awal (dah langsai)
          </button>
        )}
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

/** Tick a commitment: pick the txn that paid it (best guesses first), or tick with an amount and how you paid. */
function TickSheet(props: { item: ChecklistItem; d: AllData; candidates: Candidate[]; onClose: () => void; onSave: (sen: number | null, txn?: Txn, via?: TickVia) => void }) {
  const [amount, setAmount] = useState(props.item.amountSen ? String(props.item.amountSen / 100) : '');
  const [via, setVia] = useState<TickVia>(props.item.fromCard ? 'card' : 'cash');
  const sen = parseInput(amount);
  return (
    <Sheet title={props.item.name} onClose={props.onClose}>
      <div class="form">
        {props.candidates.length > 0 && (
          <>
            <p class="small">Transaksi mana satu bayaran ni? Tap utk tick & pautkan (Savers & semua kad):</p>
            <ul class="list">
              {props.candidates.map(({ txn, reason }) => (
                <li key={txn.id} class="tap" onClick={() => props.onSave(null, txn)}>
                  <div class="row between">
                    <b class="ellipsis">
                      {isPending(txn) && <Icon name="hourglass-medium" label="Sementara" />} 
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
            <p class="muted small">X jumpa? Tampal screenshot MAE dulu (Import → MAE), atau tick je:</p>
          </>
        )}
        <label class="field">
          <span>Berapa kau bayar (RM)?</span>
          <input class="big-input" inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} />
        </label>
        <fieldset class="field via">
          <legend>Bayar guna</legend>
          {(['cash', 'card', 'other'] as const).map((v) => (
            <label key={v} class="check">
              <input type="radio" name="via" checked={via === v} onChange={() => setVia(v)} />
              <span>
                {VIA_LABEL[v]}
                <br />
                <small class="muted">{v === 'cash' ? 'Cash ditolak sekarang' : v === 'card' ? 'Masuk bil kad cycle depan' : 'Dah keluar masa ATM / topup — x ditolak lagi'}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <button class={`btn block ${props.candidates.length ? 'ghost' : 'primary'}`} disabled={!(sen > 0)} onClick={() => props.onSave(sen, undefined, via)}>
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
            ? `Jumpa ${est.months} bulan · tertinggi ${rm(est.maxSen)} · purata ${rm(est.avgSen)}. Lepas kau mula tick, bayaran yg ditick yg diguna — tak kira gateway.`
            : 'Takde transaksi jumpa dgn keyword ni.'}
      </small>
    </label>
  );
}
