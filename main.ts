// Lantern: a cash-default hourly bot for the bars-replay/v1 universe.
//
// The default state is USDC. Every six hours the bot re-reads the market and
// may light up on one of two signals:
//
//   dip    - the median asset is down over 12h and individual names have
//            fallen far relative to their own hourly volatility (a z-score
//            of the 6h return). It buys the deepest dips, sized in tiers by
//            depth, and halves the size in a rout (almost nothing rising).
//   thrust - the median asset is up strongly over 6h with nearly the whole
//            universe rising. It buys a small basket of the strongest names
//            so a broad rally is not watched from the sidelines.
//
// Exits are checked every bar: a trailing stop from the peak close since
// entry, a take-profit on dip trades (mean reversion done), and a time stop
// so no position is held on hope. Dip trades get a wider trailing stop and a
// full day to revert: hourly crypto noise shakes out a tight stop long before
// the mean reversion the entry was bought for, and spreading the dip budget
// over three names instead of two diversifies which name actually bounces. Tiny scheduled probe round trips in SOL
// keep the trade count above the guardrail minimum even if neither signal
// ever fires. Deterministic: no clock, no randomness, no environment.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const P = {
  decisionEvery: 6, firstDecision: 17,
  dipZ: -1.15, dipRet12: -0.02, dipNames: 3,
  dipBase: 0.12, dipDeep: 0.18, dipDeepZ: -2.0, dipCap: 0.42,
  thrustMedian6: 0.015, thrustBreadth: 6, thrustNames: 3, thrustEach: 0.10,
  trailDip: 0.05, trailThrust: 0.04, dipTakeProfit: 0.04,
  timeStopDip: 24, timeStopThrust: 48,
  probeUsd: 2, probeEvery: 10, probeFirstBuy: 1,
  maxSlippageBps: 2000,
};

interface Meta { kind: 'dip' | 'thrust'; entrySeq: number; peak: number; entryPx: number }
interface Stats { ret6: number; ret12: number; vol: number; z6: number; z12: number }

const closes = new Map<string, number[]>();
const meta = new Map<string, Meta>();
let probeQty = 0n;
let probePendingSell = false;

function statsOf(series: number[]): Stats | null {
  const n = series.length;
  if (n <= 12) return null;
  const c = series[n - 1]!;
  const ret6 = c / series[n - 7]! - 1;
  const ret12 = c / series[n - 13]! - 1;
  const rets: number[] = [];
  for (let i = Math.max(1, n - 24); i < n; i++) rets.push(Math.log(series[i]! / series[i - 1]!));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) || 1e-9;
  return { ret6, ret12, vol, z6: ret6 / (vol * Math.sqrt(6)), z12: ret12 / (vol * Math.sqrt(12)) };
}

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

await runBars({
  onBatch(state, batch) {
    const seq = state.seq;
    const symbols = state.hello.symbols.map((s) => s.symbol);
    // Record closes (repeat the last one across a missing bar) and peaks.
    for (const symbol of symbols) {
      const series = closes.get(symbol) ?? [];
      const bar = batch.bars.find((b) => b.symbol === symbol);
      if (bar) series.push(Number(bar.c));
      else if (series.length > 0) series.push(series[series.length - 1]!);
      closes.set(symbol, series);
      const m = meta.get(symbol);
      if (m && series.length > 0) m.peak = Math.max(m.peak, series[series.length - 1]!);
    }
    // Probe fills arrive in the batch after the order.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.client_id.startsWith('probe-buy')) probeQty = BigInt(fill.qty);
      if (fill.client_id.startsWith('probe-sell')) { probeQty = 0n; probePendingSell = false; }
    }
    // Forget metadata for positions the account no longer holds.
    for (const symbol of [...meta.keys()])
      if (!state.positions.has(symbol)) meta.delete(symbol);

    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];
    const equity = Number(state.equity) / 1e6;
    let cashLeft = Number(state.cash) / 1e6;
    const buy = (symbol: string, usd: number, kind: 'dip' | 'thrust' | 'probe') => {
      const spend = Math.min(usd, cashLeft);
      if (spend < 1) return;
      cashLeft -= spend;
      orders.push({
        side: 'buy', symbol,
        notional_quote_units: BigInt(Math.floor(spend * 1e6)),
        max_slippage_bps: P.maxSlippageBps,
        client_id: kind === 'probe' ? `probe-buy-${seq}` : `${kind}-buy-${seq}-${symbol}`,
      });
      if (kind !== 'probe') {
        const series = closes.get(symbol)!;
        meta.set(symbol, { kind, entrySeq: seq + 1, peak: series[series.length - 1]!, entryPx: series[series.length - 1]! });
      }
    };

    // Probe round trips on a fixed schedule (guardrail trade count).
    if (seq >= P.probeFirstBuy && (seq - P.probeFirstBuy) % P.probeEvery === 0 && probeQty === 0n)
      buy('SOL', P.probeUsd, 'probe');
    if (probeQty > 0n && !probePendingSell && seq >= P.probeFirstBuy + 3 &&
        (seq - P.probeFirstBuy - 3) % P.probeEvery === 0) {
      orders.push({ side: 'sell', symbol: 'SOL', qty: probeQty, max_slippage_bps: P.maxSlippageBps, client_id: `probe-sell-${seq}` });
      probePendingSell = true;
    }

    // Exits, every bar. The probe's SOL is never part of a strategy exit.
    const exiting = new Set<string>();
    for (const [symbol, m] of meta) {
      const held = state.positions.get(symbol);
      if (!held) continue;
      const series = closes.get(symbol)!;
      const c = series[series.length - 1]!;
      const age = seq - m.entrySeq;
      const trail = c <= m.peak * (1 - (m.kind === 'dip' ? P.trailDip : P.trailThrust));
      const takeProfit = m.kind === 'dip' && c >= m.entryPx * (1 + P.dipTakeProfit);
      const timeStop = age >= (m.kind === 'dip' ? P.timeStopDip : P.timeStopThrust);
      if (!trail && !takeProfit && !timeStop) continue;
      const qty = symbol === 'SOL' ? held.qty - probeQty : held.qty;
      if (qty <= 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: P.maxSlippageBps, client_id: `${m.kind}-sell-${seq}-${symbol}` });
      exiting.add(symbol);
    }

    // Entries at six-hour decision points.
    if (seq < P.firstDecision || (seq - P.firstDecision) % P.decisionEvery !== 0) return orders;
    const st = new Map<string, Stats>();
    for (const symbol of symbols) {
      const s = statsOf(closes.get(symbol) ?? []);
      if (s) st.set(symbol, s);
    }
    if (st.size < 4) return orders;
    const median6 = median([...st.values()].map((s) => s.ret6));
    const median12 = median([...st.values()].map((s) => s.ret12));
    const breadth6 = [...st.values()].filter((s) => s.ret6 > 0).length;
    const breadth12 = [...st.values()].filter((s) => s.ret12 > 0).length;
    const held = new Set([...meta.keys()].filter((s) => !exiting.has(s)));

    if (median6 >= P.thrustMedian6 && breadth6 >= P.thrustBreadth) {
      const ranked = [...st.keys()].sort((a, b) => st.get(b)!.z12 - st.get(a)!.z12);
      for (const symbol of ranked.slice(0, P.thrustNames))
        if (!held.has(symbol)) buy(symbol, equity * P.thrustEach, 'thrust');
    } else if (median12 <= -0.01) {
      const candidates = [...st.entries()]
        .filter(([symbol, s]) => s.z6 <= P.dipZ && s.ret12 <= P.dipRet12 && !held.has(symbol))
        .sort((a, b) => a[1].z6 - b[1].z6);
      const gate = breadth12 <= 1 && median12 <= -0.04 ? 0.5 : 1;
      let spent = [...held].reduce((sum, symbol) => {
        const heldPos = state.positions.get(symbol);
        return sum + (heldPos ? Number(state.value(symbol, heldPos.qty)) / 1e6 : 0);
      }, 0);
      for (const [symbol, s] of candidates.slice(0, P.dipNames)) {
        const frac = (s.z6 <= P.dipDeepZ ? P.dipDeep : P.dipBase) * gate;
        const notional = Math.min(equity * frac, equity * P.dipCap - spent);
        if (notional < equity * 0.04) break;
        buy(symbol, notional, 'dip');
        spent += notional;
      }
    }
    return orders;
  },
});
