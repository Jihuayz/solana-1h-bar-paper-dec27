// Solana 1H bar paper bot (Dec 27): volatility-scaled rotation.
//
// Seventy-two scored hourly bars, ranked by net PnL, a prize only
// for beating the house baseline, at least 8 trades and at most
// 25% drawdown to qualify at all. Where a patient trend bot
// spreads four equal legs and re-ranks twice a day, this one is
// the opposite temperament: it re-ranks every 6 scored bars and
// concentrates in the top two names only, because over 72 bars a
// move that is still accelerating is worth more than a diversified
// book of yesterday's winners.
//
// The score is return per unit of risk, not raw return: 12-bar
// return divided by 24-bar hourly volatility, plus a bonus for
// 3-bar acceleration, so a name grinding up steadily outranks a
// name that gapped once and has been falling since. A name must
// also sit above its 20-bar mean; below it, the move is over
// whatever the score says. Each leg targets 45% of equity, then
// the venue's 25% weight cap trims it to what is allowed, and a
// leg is skipped outright when the modelled pool impact exceeds
// 50 bps: at this turnover, entry cost is the strategy's tax.
//
// Exits are checked every bar and are deliberately impatient: a
// leg up 9% is sold into strength before the hourly bar can take
// it back, a leg down 5% from cost is cut, and a leg that peaked
// 4% up and gave back 5% from the peak is sold too. Cash is a
// position: when nothing qualifies, the book holds nothing.
//
// Guardrail: if the rotation has been quiet, from scored bar 48
// the bot forces small rotations (sell the weakest leg, buy the
// best name not held) until a dozen orders have been sent,
// comfortably over the 8-trade minimum. Deterministic: no clock,
// no randomness, no network; prices are compared as scaled
// bigints and only ratios are taken as floats for ranking.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 6; // scored bars between ranking passes
const MAX_HOLDS = 2;
const LEG_SHARE = 0.45; // target per leg before the weight cap
const TAKE_PROFIT = 1.09; // sell a leg up 9% into strength
const STOP_LOSS = 0.95; // sell below 95% of average cost
const TRAIL_ARM = 1.04; // trailing exit arms after a 4% peak gain
const TRAIL_GIVEBACK = 0.95; // sell 5% below the peak value
const MAX_IMPACT_BPS = 50n;
const MAX_SLIPPAGE_BPS = 500;
const MIN_ORDERS = 12; // comfortably over the 8-trade guardrail
const FORCE_FROM = 48; // scored bar from which a quiet book rotates
const FORCE_UNTIL = 68; // last bar a forced rotation can still fill

/** Close history per symbol, one entry per batch (null = no bar). */
const closes = new Map<string, (bigint | null)[]>();
/** Peak value/cost ratio seen per held symbol, for the trailing exit. */
const peakRatio = new Map<string, number>();
let nextRebalance = 0;
let entering: string[] | null = null;
let ordersSent = 0;
let lastForced = -100;

function series(symbol: string): number[] {
  const out: number[] = [];
  for (const c of closes.get(symbol) ?? []) if (c !== null) out.push(Number(c));
  return out;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Hourly volatility over the last 24 bars, floored so a flat
 *  name cannot win the ranking by dividing by almost nothing. */
function volatility(px: number[]): number {
  let sq = 0;
  let n = 0;
  for (let i = Math.max(1, px.length - 24); i < px.length; i++) {
    const r = Math.log(px[i] / px[i - 1]);
    sq += r * r;
    n++;
  }
  return Math.max(n > 0 ? Math.sqrt(sq / n) : 0.01, 0.003);
}

/**
 * Risk-scaled momentum score, or null when the name fails the
 * filters: above its 20-bar mean and a positive 12-bar return.
 */
function momentumScore(symbol: string): number | null {
  const px = series(symbol);
  if (px.length < 14) return null;
  const last = px[px.length - 1];
  const back = (bars: number): number =>
    px.length > bars ? last / px[px.length - 1 - bars] - 1 : 0;
  const ret12 = back(12);
  const ret3 = back(3);
  const sma20 = mean(px.slice(-Math.min(20, px.length)));
  if (last <= sma20 || ret12 <= 0) return null;
  return ret12 / (volatility(px) + 0.01) + 2.0 * ret3;
}

/** The legs for this rebalance, best score first. */
function picks(state: BarsState): string[] {
  const slots = Math.min(
    MAX_HOLDS,
    state.hello.caps.max_open_positions,
    state.hello.caps.max_orders_per_bar,
  );
  return state.hello.symbols
    .map(({ symbol }) => ({ symbol, score: momentumScore(symbol) }))
    .filter((x): x is { symbol: string; score: number } => x.score !== null && x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, slots)
    .map((x) => x.symbol);
}

/** Buys toward the target legs, respecting every cap. */
function buys(state: BarsState, want: string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of want) {
    if (state.close(symbol) === null) continue;
    const target = (BigInt(Math.round(LEG_SHARE * 10_000)) * state.equity) / BPS;
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    if (heldValue >= (target * 4n) / 5n) continue; // already at weight
    let spend = target - heldValue;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend <= 0n || spend < BigInt(fees.min_notional_quote_units)) continue;
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > MAX_IMPACT_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= spend;
    if (orders.length >= caps.max_orders_per_bar) break;
  }
  return orders;
}

function sellAll(state: BarsState, symbols: string[]): OrderInput[] {
  return symbols
    .filter((s) => state.positions.has(s))
    .slice(0, state.hello.caps.max_orders_per_bar)
    .map((symbol) => ({
      side: 'sell' as const,
      symbol,
      qty: state.positions.get(symbol)!.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    }));
}

/** Positions the impatient exits want sold right now. */
function exits(state: BarsState): string[] {
  const out: string[] = [];
  for (const [symbol, p] of state.positions) {
    const value = state.value(symbol, p.qty);
    if (value <= 0n || p.cost <= 0n) continue;
    const ratio = Number(value) / Number(p.cost);
    const peak = Math.max(peakRatio.get(symbol) ?? ratio, ratio);
    peakRatio.set(symbol, peak);
    if (ratio >= TAKE_PROFIT) out.push(symbol);
    else if (ratio < STOP_LOSS) out.push(symbol);
    else if (peak > TRAIL_ARM && ratio < peak * TRAIL_GIVEBACK) out.push(symbol);
  }
  for (const symbol of [...peakRatio.keys()]) {
    if (!state.positions.has(symbol)) peakRatio.delete(symbol);
  }
  return out;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const list = closes.get(symbol) ?? [];
      list.push(state.close(symbol));
      closes.set(symbol, list);
    }
    if (state.warmingUp) return [];
    const elapsed = batch.seq - state.warmupBars;
    const finish = (orders: OrderInput[]): OrderInput[] => {
      ordersSent += orders.length;
      return orders;
    };

    // Buys queued by a rebalance that sold first: the proceeds are
    // cash now, so spend them before anything else this bar.
    if (entering !== null) {
      const want = entering;
      entering = null;
      return finish(buys(state, want));
    }

    const stopped = exits(state);
    if (stopped.length > 0) return finish(sellAll(state, stopped));

    // Late-window trade-count guardrail: a quiet book rotates its
    // weakest leg into the best name it does not hold.
    if (elapsed >= FORCE_FROM && elapsed <= FORCE_UNTIL && ordersSent < MIN_ORDERS && elapsed - lastForced >= 3) {
      lastForced = elapsed;
      let want = picks(state);
      if (want.length === 0) {
        const ranked = state.hello.symbols
          .map(({ symbol }) => {
            const px = series(symbol);
            const ret = px.length > 12 ? px[px.length - 1] / px[px.length - 13] - 1 : -Infinity;
            return { symbol, ret };
          })
          .filter((x) => !state.positions.has(x.symbol))
          .sort((a, b) => b.ret - a.ret);
        if (ranked.length > 0) want = [ranked[0].symbol];
      }
      const fresh = want.find((s) => !state.positions.has(s));
      if (state.positions.size > 0 && fresh) {
        let weakest = '';
        let worst = Infinity;
        for (const [symbol, p] of state.positions) {
          const ratio = p.cost > 0n ? Number(state.value(symbol, p.qty)) / Number(p.cost) : 1;
          if (ratio < worst) {
            worst = ratio;
            weakest = symbol;
          }
        }
        entering = [fresh];
        return finish(sellAll(state, [weakest]));
      }
      if (fresh) return finish(buys(state, [fresh]));
    }

    if (elapsed < nextRebalance) return [];
    nextRebalance = elapsed + REBALANCE_EVERY;
    const want = picks(state);
    const keep = new Set(want);
    const sells = [...state.positions.keys()].filter((s) => !keep.has(s));
    if (sells.length === 0) return finish(buys(state, want));
    entering = want; // buy next bar, once the sell proceeds are cash
    return finish(sellAll(state, sells));
  },
});
