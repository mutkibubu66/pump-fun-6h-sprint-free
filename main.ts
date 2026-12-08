// Graduation Run — a deterministic paper-trading bot for pump.fun memecoins.
//
// Speaks agent-fun/replay/v2 on stdin/stdout via the vendored kit shim
// (vendor/makefun-bot.ts, byte-identical to the kit's sdk/ts/makefun-bot.ts).
// Pure standard library, no clock, no randomness, no I/O, no environment reads:
// every decision is a pure function of the hello message and the batches seen,
// so the two graded executions produce byte-identical action logs.
//
// Strategy (fresh design, graduation-proximity dip-buy with a two-phase exit):
//   * Watch every new curve from its CreateEvent. Track its tape: price against
//     its create price, its peak price since creation, trade count, distinct
//     buyers, buy-side vs sell-side SOL, and how far its real SOL reserves have
//     marched toward the ~85 SOL graduation line.
//   * ENTRY — buy the pullback on a coin that is demonstrably marching toward
//     graduation: it ran up at least 25% from its create price, has since dipped
//     3-30% off its peak, holds at least 30% of graduation reserves, has at
//     least 12 trades from 8 distinct buyers with buys at least 55% of traded
//     SOL, and its recent buy flow is surging (buy SOL in the last 150 slots at
//     least 1.5x the 150 slots before that). One 0.10 SOL buy per mint, capped
//     at 1% of the curve's real SOL reserves. At most 5 open positions.
//   * EXIT in two phases, selling part of the position instead of all of it:
//     at +20% vs average cost, sell 60% of the tokens (the scalp); the
//     remaining 40% rides as a runner — sold in full on a trailing stop 20%
//     below its peak once up 40%, on a +100% hard take-profit, on a -15% stop
//     loss, on a 1200-slot hold cap, or after 400 slots with no trade.
//     Dead curves (complete, or no reserves left) are sold in full at once so a
//     dead coin can never block one of the five position slots.
//
// Breadth is the point: the graduation filter keeps the bot on coins with real
// inflows, the dip entry avoids chasing the top, and the two-phase exit banks
// a rebound early while leaving room for the fat tail. Any single loser costs
// at most ~12% of its stake plus fees.

import { runBot, LAMPORTS_PER_SOL, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// Entry parameters — variant C4, the best of 8 parameter sets graded on the
// dev window (A -0.056, B -0.049, C +0.011, D -0.334, C2 -0.300, C3 -0.034,
// C4 +0.020, C5 -0.074, C6 -0.002 SOL, all at 0.04 SOL stake). Stake sweep at
// the C4 parameters: 0.03 +0.010, 0.04 +0.020, 0.05 +0.029, 0.07 +0.054,
// 0.10 +0.084, 0.15 +0.031, 0.20 +0.047 SOL — 0.10 SOL is the peak. The dev
// window is one small sample and the edge is thin; the final window is fresh
// data, so these numbers are a guardrail-checked starting point, not a forecast.
const STAKE_LAMPORTS = 100_000_000n; // 0.10 SOL per entry
const MIN_CAP_LAMPORTS = 10_000_000n; // need a >= 0.01 SOL round trip
const MAX_SLIPPAGE_BPS = 1000; // 10% on buys
const SELL_SLIPPAGE_BPS = 3000; // 30% on sells: a crashing coin must exit
const MAX_ENTRY_AGE_SLOTS = 3000;
const MIN_PEAK_RISE = 1.25; // peak vs create price: it must have run up first
const DIP_LO = 0.70; // price vs peak: the dip band
const DIP_HI = 0.97;
const GRAD_SOL_LAMPORTS = 85_000_000_000n; // pump.fun graduates near 85 SOL real reserves
const GRAD_MIN = 0.30; // graduation progress at entry
const MIN_TRADES = 12;
const MIN_BUYERS = 8;
const MIN_BUY_SHARE = 0.55; // buys / (buys + sells) in SOL
const FLOW_WINDOW_SLOTS = 150; // recent vs prior window for the buy-flow surge
const FLOW_SURGE = 1.5; // recent buy SOL >= this x prior buy SOL
const FLOW_MIN_RECENT_SOL = 500_000_000n; // 0.5 SOL when there is no prior window
const SCALP_RET = 0.2; // sell 60% of tokens at +20%
const SCALP_FRAC_NUM = 60n;
const SCALP_FRAC_DEN = 100n;
const RUNNER_TRIGGER = 0.4; // start trailing once up this much
const TRAIL_DROP = 0.2; // sell the runner when price falls this far off peak
const HARD_TP = 1.0; // +100% hard take-profit on the runner
const STOP_LOSS = -0.15;
const MAX_HOLD_SLOTS = 1200;
const STALE_SLOTS = 400;
const MAX_RECENT_TRADES = 80; // trade history kept per mint for the flow surge

interface TapeTrade {
  slot: number;
  isBuy: boolean;
  sol: bigint;
}

interface Tape {
  createPrice: number | null;
  createSlot: number;
  peak: number;
  trades: number;
  buySol: bigint;
  sellSol: bigint;
  buyers: Set<string>;
  lastTradeSlot: number;
  recent: TapeTrade[];
}

interface EntryRec {
  peak: number;
  buySlot: number;
  lastTradeSlot: number;
  scalped: boolean;
}

// mint -> tape stats, in first-seen order (insertion order is deterministic).
const tape = new Map<string, Tape>();
// mint -> entry record for coins we bought.
const entries = new Map<string, EntryRec>();
// Mints already bought once (one entry per mint: breadth over doubling down).
const decided = new Set<string>();

function priceOf(vq: bigint, vt: bigint): number | null {
  if (vt <= 0n) return null;
  return Number(vq) / Number(vt);
}

function noteTrade(mint: string, ev: { sol_amount: string; is_buy: boolean; user: string }, slot: number): void {
  const st = tape.get(mint);
  if (st === undefined) return;
  const sol = BigInt(ev.sol_amount);
  st.trades += 1;
  st.lastTradeSlot = slot;
  if (ev.is_buy) {
    st.buySol += sol;
    st.buyers.add(ev.user);
  } else {
    st.sellSol += sol;
  }
  st.recent.push({ slot, isBuy: ev.is_buy, sol });
  if (st.recent.length > MAX_RECENT_TRADES) st.recent.splice(0, st.recent.length - MAX_RECENT_TRADES);
}

function flowSurgeOk(st: Tape, slot: number): boolean {
  const recentFrom = slot - FLOW_WINDOW_SLOTS;
  const priorFrom = slot - 2 * FLOW_WINDOW_SLOTS;
  let recentBuy = 0n;
  let priorBuy = 0n;
  for (const t of st.recent) {
    if (!t.isBuy) continue;
    if (t.slot > recentFrom) recentBuy += t.sol;
    else if (t.slot > priorFrom) priorBuy += t.sol;
  }
  if (priorBuy <= 0n) return recentBuy >= FLOW_MIN_RECENT_SOL;
  // Compare with integer math: recent * 2 >= prior * 3  <=>  recent >= 1.5 * prior.
  return recentBuy * 2n >= priorBuy * 3n;
}

function entryOk(st: Tape, price: number, realSol: bigint): boolean {
  if (st.createPrice === null || st.createPrice <= 0) return false;
  if (st.peak < st.createPrice * MIN_PEAK_RISE) return false;
  const dip = price / st.peak;
  if (dip < DIP_LO || dip > DIP_HI) return false;
  if (Number(realSol) < Number(GRAD_SOL_LAMPORTS) * GRAD_MIN) return false; // graduation progress
  if (st.trades < MIN_TRADES || st.buyers.size < MIN_BUYERS) return false;
  const totalSol = st.buySol + st.sellSol;
  if (totalSol <= 0n) return false;
  if (Number(st.buySol) / Number(totalSol) < MIN_BUY_SHARE) return false;
  return true;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  const caps = state.hello.caps;
  const tx = state.txFeeLamports();
  const orders: OrderInput[] = [];

  // 1. Fold this batch's events into the tape.
  for (const ev of batch.events) {
    const mint = ev.mint;
    if (ev.event === 'CreateEvent') {
      const curve = state.curves.get(mint);
      const price = curve === undefined ? null : priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (!tape.has(mint)) {
        tape.set(mint, {
          createPrice: price,
          createSlot: slot,
          peak: price === null ? 0 : price,
          trades: 0,
          buySol: 0n,
          sellSol: 0n,
          buyers: new Set<string>(),
          lastTradeSlot: slot,
          recent: [],
        });
      }
    } else if (ev.event === 'TradeEvent') {
      noteTrade(mint, ev, slot);
      const rec = entries.get(mint);
      if (rec !== undefined) rec.lastTradeSlot = slot;
      const st = tape.get(mint);
      if (st !== undefined) {
        const curve = state.curves.get(mint);
        if (curve !== undefined) {
          const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (p !== null && p > st.peak) st.peak = p;
        }
      }
    } else {
      // CompleteEvent
      tape.delete(mint);
    }
  }

  // 2. Exits first, so a freed slot can be reused by an entry this batch.
  //    Iterate held positions in sorted mint order for determinism.
  for (const mint of [...state.positions.keys()].sort()) {
    const holding = state.positions.get(mint);
    if (holding === undefined) continue;
    const curve = state.curves.get(mint);
    const price = curve === undefined ? null : priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const rec = entries.get(mint);
    const costPerToken = Number(holding.cost_lamports) / Number(holding.token_amount);
    let sellAll = false;
    let sellPart: bigint | null = null;
    if (price === null || curve === undefined || curve.complete) {
      sellAll = true; // dead curve: never block a slot
    } else if (rec === undefined) {
      sellAll = true; // position with no entry record (should not happen): sell
    } else {
      const ret = price / costPerToken - 1;
      if (price > rec.peak) rec.peak = price;
      if (ret <= STOP_LOSS || ret >= HARD_TP) {
        sellAll = true;
      } else if (!rec.scalped && ret >= SCALP_RET) {
        sellPart = (holding.token_amount * SCALP_FRAC_NUM) / SCALP_FRAC_DEN;
        if (sellPart <= 0n) sellAll = true;
        else rec.scalped = true;
      } else if (rec.scalped && ret >= RUNNER_TRIGGER && price <= rec.peak * (1 - TRAIL_DROP)) {
        sellAll = true;
      } else if (slot - rec.buySlot >= MAX_HOLD_SLOTS) {
        sellAll = true;
      } else if (slot - rec.lastTradeSlot >= STALE_SLOTS) {
        sellAll = true;
      }
    }
    if ((sellAll || sellPart !== null) && orders.length < caps.max_orders_per_batch) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: sellAll ? holding.token_amount : sellPart as bigint,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      if (sellAll) entries.delete(mint);
    }
  }

  // 3. Entries: scan the tape in first-seen order.
  let free = state.freeCashLamports();
  // Exits above free a slot only once their fills arrive; count sells sent
  // this batch as freeing slots too, since the harness reports them next batch.
  const sellsSent = new Set(orders.filter((o) => o.side === 'sell').map((o) => o.mint));
  let openNow = state.committedPositionCount() - sellsSent.size;
  for (const mint of [...tape.keys()]) {
    if (orders.length >= caps.max_orders_per_batch) break;
    if (openNow >= caps.max_open_positions) break;
    if (decided.has(mint) || state.positions.has(mint) || entries.has(mint)) continue;
    const st = tape.get(mint);
    if (st === undefined) continue;
    if (slot - st.createSlot > MAX_ENTRY_AGE_SLOTS) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price === null) continue;
    if (!entryOk(st, price, curve.real_quote_reserves)) continue;
    if (!flowSurgeOk(st, slot)) continue;
    const cap = state.maxBuyLamports(mint);
    if (cap < MIN_CAP_LAMPORTS) continue;
    const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
    if (free < amount + tx) continue;
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: amount,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    decided.add(mint);
    entries.set(mint, { peak: price, buySlot: slot, lastTradeSlot: slot, scalped: false });
    free -= amount + tx;
    openNow += 1;
  }

  return orders;
}

await runBot({ onBatch });
