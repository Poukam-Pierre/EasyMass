/**
 * The pricing engine from "EasyMess pricing & simulation spec" (Dec 2026),
 * as pure functions over a config object, so checkout, payouts, reporting
 * and the simulator all share one implementation. No Nest, no Prisma, no
 * I/O: PricingService loads the admin-editable part of the config from the
 * database and passes it in.
 *
 * All money is computed in XAF as floating point; round only when storing
 * or paying (see roundMoney).
 */

export type IntlCurrency = 'EUR' | 'USD';

export const INTL_CURRENCIES: readonly IntlCurrency[] = ['EUR', 'USD'];

export interface PricingConfig {
  // Checkout rules: stored in PricingSettings, editable by admins.
  /** Platform fee on local orders, % of the parish price. */
  localFeePct: number;
  /** Minimum local platform fee, XAF. */
  localMinFee: number;
  /** The minimum fee applies when the parish price is below this, XAF. */
  localMinFeeBelow: number;
  /** What the parish receives for an international Mass, XAF. */
  intlParishAmount: number;
  intlPriceEur: number;
  intlPriceUsd: number;
  /** Ceilings the international buyer price must not exceed. */
  intlCapEur: number;
  intlCapUsd: number;
  /** Smallest amount a parish may withdraw at once, XAF. */
  minWithdrawal: number;

  // Economics and simulation: spec defaults, not used to charge anyone.
  fxEurXaf: number;
  fxUsdXaf: number;
  notchCollectPct: number;
  notchPayoutPct: number;
  paypalCollectPct: number;
  payoneerTransferPct: number;
  withdrawalFeePct: number;
  waMsgUsd: number;
  msgsPerOrder: number;
  intlRefundPct: number;
  usdFxLossPct: number;
  devCost: number;
  serverYear: number;
  ordersMonth: number;
  localSharePct: number;
  rampMonths: number;
}

/** The defaults every figure in the spec is computed with (section 4). */
export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  localFeePct: 15,
  localMinFee: 150,
  localMinFeeBelow: 2000,
  intlParishAmount: 5000,
  intlPriceEur: 15,
  intlPriceUsd: 17,
  intlCapEur: 18,
  intlCapUsd: 20,
  minWithdrawal: 10_000,
  fxEurXaf: 655.957,
  fxUsdXaf: 607,
  notchCollectPct: 2.5,
  notchPayoutPct: 1.5,
  paypalCollectPct: 10.4,
  payoneerTransferPct: 3,
  withdrawalFeePct: 2,
  waMsgUsd: 0.0083,
  msgsPerOrder: 3,
  intlRefundPct: 2,
  usdFxLossPct: 0,
  devCost: 1_056_000,
  serverYear: 80_000,
  ordersMonth: 200,
  localSharePct: 70,
  rampMonths: 6,
};

export function isIntlCurrency(currency: string): currency is IntlCurrency {
  return (INTL_CURRENCIES as readonly string[]).includes(currency);
}

/** Problems that make a config unusable; empty when it is valid. */
export function validatePricingConfig(cfg: PricingConfig): string[] {
  const problems: string[] = [];
  if (cfg.intlPriceEur > cfg.intlCapEur) {
    problems.push(`intlPriceEur (${cfg.intlPriceEur}) exceeds intlCapEur (${cfg.intlCapEur})`);
  }
  if (cfg.intlPriceUsd > cfg.intlCapUsd) {
    problems.push(`intlPriceUsd (${cfg.intlPriceUsd}) exceeds intlCapUsd (${cfg.intlCapUsd})`);
  }
  const mustBePositive: (keyof PricingConfig)[] = [
    'intlParishAmount',
    'intlPriceEur',
    'intlPriceUsd',
  ];
  for (const key of mustBePositive) {
    if (!(cfg[key] > 0)) problems.push(`${key} must be greater than 0`);
  }
  const mustBeNonNegative: (keyof PricingConfig)[] = [
    'localFeePct',
    'localMinFee',
    'localMinFeeBelow',
    'minWithdrawal',
  ];
  for (const key of mustBeNonNegative) {
    if (!(cfg[key] >= 0)) problems.push(`${key} must not be negative`);
  }
  return problems;
}

/** Local order (buyer in Cameroon, pays XAF): 15% on top of the parish
 * price, at least 150 XAF when that price is below 2,000 XAF. */
export function localQuote(
  parishPrice: number,
  cfg: PricingConfig
): { fee: number; buyerPays: number } {
  const pctFee = parishPrice * (cfg.localFeePct / 100);
  const fee =
    parishPrice < cfg.localMinFeeBelow
      ? Math.max(pctFee, cfg.localMinFee)
      : pctFee;
  return { fee, buyerPays: parishPrice + fee };
}

/** International order (pays EUR or USD): a fixed price whatever the
 * parish, which receives a fixed XAF amount. */
export function intlQuote(
  currency: string,
  cfg: PricingConfig
): { buyerPays: number; currency: IntlCurrency; parishAmount: number } {
  if (!isIntlCurrency(currency)) {
    throw new Error(`International orders are priced in EUR or USD, not ${currency}.`);
  }
  return {
    buyerPays: currency === 'EUR' ? cfg.intlPriceEur : cfg.intlPriceUsd,
    currency,
    parishAmount: cfg.intlParishAmount,
  };
}

export type PricedOrder =
  | { type: 'local'; parishPrice: number }
  | { type: 'intl'; currency: IntlCurrency };

/** Every line of the spec's worked-examples table, in XAF. */
export interface OrderEconomics {
  parishReceives: number;
  buyerPays: number;
  /** Platform fee (local) or the gap over the parish amount (international). */
  feeOrGap: number;
  collection: number;
  transfer: number;
  fxLoss: number;
  payout: number;
  withdrawal: number;
  whatsapp: number;
  refundLoss: number;
  margin: number;
}

/** WhatsApp cost per order, XAF (same for both order types). */
export function whatsappCostPerOrder(cfg: PricingConfig): number {
  return cfg.msgsPerOrder * cfg.waMsgUsd * cfg.fxUsdXaf;
}

export function orderEconomics(order: PricedOrder, cfg: PricingConfig): OrderEconomics {
  const N = whatsappCostPerOrder(cfg);

  if (order.type === 'local') {
    const P = order.parishPrice;
    const { fee, buyerPays: G } = localQuote(P, cfg);
    const C = (cfg.notchCollectPct / 100) * G;
    const W = (cfg.withdrawalFeePct / 100) * P;
    const O = (cfg.notchPayoutPct / 100) * (P + W);
    return {
      parishReceives: P,
      buyerPays: G,
      feeOrGap: fee,
      collection: C,
      transfer: 0,
      fxLoss: 0,
      payout: O,
      withdrawal: W,
      whatsapp: N,
      refundLoss: 0,
      margin: fee - (C + O + W + N),
    };
  }

  const { buyerPays: price, parishAmount } = intlQuote(order.currency, cfg);
  const fx = order.currency === 'EUR' ? cfg.fxEurXaf : cfg.fxUsdXaf;
  const G = price * fx;
  const C = (cfg.paypalCollectPct / 100) * G;
  const T = (cfg.payoneerTransferPct / 100) * (G - C);
  // EUR is pegged to XAF, so only USD carries an exchange loss.
  const S = order.currency === 'USD' ? (cfg.usdFxLossPct / 100) * (G - C) : 0;
  const W = (cfg.withdrawalFeePct / 100) * parishAmount;
  const O = (cfg.notchPayoutPct / 100) * (parishAmount + W);
  const R = (cfg.intlRefundPct / 100) * (C + N);
  return {
    parishReceives: parishAmount,
    buyerPays: G,
    feeOrGap: G - parishAmount,
    collection: C,
    transfer: T,
    fxLoss: S,
    payout: O,
    withdrawal: W,
    whatsapp: N,
    refundLoss: R,
    margin: G - parishAmount - (C + T + S + O + W + N + R),
  };
}

/** The local parish prices the blended margin weights equally. */
const BLENDED_LOCAL_PRICES = [1000, 3000, 5000];

/** Margin per order across the order mix (spec section 5). */
export function blendedMargin(cfg: PricingConfig): number {
  const s = cfg.localSharePct / 100;
  const local =
    BLENDED_LOCAL_PRICES.reduce(
      (sum, P) => sum + orderEconomics({ type: 'local', parishPrice: P }, cfg).margin,
      0
    ) / BLENDED_LOCAL_PRICES.length;
  const intl =
    (orderEconomics({ type: 'intl', currency: 'USD' }, cfg).margin +
      orderEconomics({ type: 'intl', currency: 'EUR' }, cfg).margin) /
    2;
  return s * local + (1 - s) * intl;
}

const PAYBACK_HORIZON_MONTHS = 120;

/** Month-by-month cash: the first month cash is back to 0 or above, or
 * null ("never") within 120 months. `cash` holds the balance at the end
 * of each month, index 0 being the start. */
export function payback(cfg: PricingConfig): { month: number | null; cash: number[] } {
  const m = blendedMargin(cfg);
  let cash = -(cfg.devCost + cfg.serverYear);
  const series = [cash];
  let month: number | null = null;
  for (let t = 1; t <= PAYBACK_HORIZON_MONTHS; t++) {
    // Months 13, 25, 37, ...: the next year's server and domain.
    if (t > 1 && (t - 1) % 12 === 0) cash -= cfg.serverYear;
    const orders = cfg.ordersMonth * Math.min(1, t / cfg.rampMonths);
    cash += orders * m;
    series.push(cash);
    if (month === null && cash >= 0) month = t;
  }
  return { month, cash: series };
}

/** Rounds half up to the currency's smallest unit: whole francs for XAF,
 * cents otherwise. Only for an amount that is stored or paid. */
export function roundMoney(amount: number, currency: string): number {
  const factor = currency === 'XAF' ? 1 : 100;
  // toPrecision drops float noise first (2.675 * 100 is 267.49999...), so
  // a true half rounds up. Amounts are never negative here.
  return Math.round(Number((amount * factor).toPrecision(12))) / factor;
}

// ---------------------------------------------------------------------------
// Mobile-money cash-out fees (paid by the platform for the parish)
// ---------------------------------------------------------------------------

export type MobileOperator = 'MTN' | 'ORANGE';

/** One row of an operator's cash-out fee grid: withdrawing an amount in
 * [from, to] XAF costs `pct`% of it plus `fixed` XAF (a flat fee is
 * pct 0). Fractions of a franc are rounded up. */
export interface CashoutFeeBand {
  from: number;
  to: number;
  pct: number;
  fixed: number;
}

/** MTN Mobile Money and Orange Money Cameroon customer cash-out grids, as
 * published on 13 Dec 2026 ("grilles_retraits_depots_MTN_Orange_Cameroun_
 * 2026"). Defaults only: the live grids are in CashoutFeeGrid. */
export const DEFAULT_CASHOUT_GRIDS: Record<MobileOperator, CashoutFeeBand[]> = {
  // 1% + 0.2% tax + 4 F in the middle band.
  MTN: [
    { from: 100, to: 4166, pct: 0, fixed: 54 },
    { from: 4167, to: 333332, pct: 1.2, fixed: 4 },
    { from: 333333, to: 500000, pct: 0, fixed: 4004 },
  ],
  ORANGE: [
    { from: 50, to: 4999, pct: 0, fixed: 54 },
    { from: 5000, to: 399999, pct: 1, fixed: 4 },
    { from: 400000, to: 500000, pct: 0, fixed: 4004 },
  ],
};

/** Problems that make a grid unusable; empty when it is valid. Bands must
 * be in order, whole francs, and contiguous (each starts the franc after
 * the previous one ends), so every amount in range has exactly one fee. */
export function validateCashoutGrid(bands: CashoutFeeBand[]): string[] {
  if (bands.length === 0) return ['The grid needs at least one band.'];
  const problems: string[] = [];
  bands.forEach((band, i) => {
    const row = `Band ${i + 1}`;
    if (![band.from, band.to].every(Number.isInteger)) {
      problems.push(`${row}: amounts must be whole francs.`);
    }
    if (!(band.from >= 0 && band.to >= band.from)) {
      problems.push(`${row}: "to" must not be below "from".`);
    }
    if (!(band.pct >= 0 && band.fixed >= 0)) {
      problems.push(`${row}: fees must not be negative.`);
    }
    if (i > 0 && band.from !== bands[i - 1].to + 1) {
      problems.push(`${row} must start at ${bands[i - 1].to + 1}.`);
    }
  });
  return problems;
}

/** The operator's fee to cash out exactly `amount` XAF, or null when the
 * grid does not cover that amount. */
export function cashoutFee(amount: number, bands: CashoutFeeBand[]): number | null {
  const band = bands.find((b) => amount >= b.from && amount <= b.to);
  if (!band) return null;
  // toPrecision drops float noise so 1.2% of 10,000 + 4 stays 124.
  return Math.ceil(Number(((band.pct / 100) * amount + band.fixed).toPrecision(12)));
}

/**
 * How much to send so the parish, after paying the operator's cash-out fee
 * on what it received, holds exactly `amount` XAF: the smallest whole
 * `send` with send - fee(send) >= amount. Null when that would exceed the
 * largest single cash-out the grid allows.
 */
export function cashoutGrossUp(
  amount: number,
  bands: CashoutFeeBand[]
): { send: number; fee: number } | null {
  const target = Math.ceil(amount);
  const keeps = (send: number) => {
    const fee = cashoutFee(send, bands);
    return fee !== null && send - fee >= target;
  };
  const first = bands[0].from;
  const last = bands[bands.length - 1].to;

  // Start from the fixed point send = target + fee(send), then walk a few
  // francs to the smallest send that still leaves the parish `target`
  // (fees round up and change at band edges, so it can be off by one).
  let send = Math.max(target, first);
  for (let i = 0; i < 50; i++) {
    const fee = cashoutFee(send, bands);
    if (fee === null) return null;
    const next = Math.max(target + fee, first);
    if (next === send) break;
    send = next;
  }
  while (!keeps(send)) {
    send += 1;
    if (send > last) return null;
  }
  while (send - 1 >= first && keeps(send - 1)) send -= 1;
  return { send, fee: cashoutFee(send, bands) as number };
}

/** The largest amount a parish can ask for in one cash-out. */
export function maxCashoutRequest(bands: CashoutFeeBand[]): number {
  const last = bands[bands.length - 1].to;
  return last - (cashoutFee(last, bands) as number);
}
