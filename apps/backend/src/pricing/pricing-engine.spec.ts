import {
  DEFAULT_PRICING_CONFIG as cfg,
  blendedMargin,
  intlQuote,
  localQuote,
  orderEconomics,
  payback,
  roundMoney,
  validatePricingConfig,
} from './pricing-engine';

/** Section 9 of the pricing spec: default config, values to 2 decimals. */
describe('pricing engine: spec test cases', () => {
  it.each([
    [800, 150.0, 950.0, 82.9],
    [1000, 150.0, 1150.0, 70.84],
    [1999, 299.85, 2298.85, 156.7],
    [2000, 300.0, 2300.0, 156.79],
    [3000, 450.0, 3450.0, 242.74],
    [5000, 750.0, 5750.0, 414.64],
  ])('local P = %d', (P, fee, buyerPays, margin) => {
    const quote = localQuote(P, cfg);
    expect(quote.fee).toBeCloseTo(fee, 2);
    expect(quote.buyerPays).toBeCloseTo(buyerPays, 2);
    expect(orderEconomics({ type: 'local', parishPrice: P }, cfg).margin).toBeCloseTo(margin, 2);
  });

  it('international USD', () => {
    expect(intlQuote('USD', cfg)).toEqual({ buyerPays: 17, currency: 'USD', parishAmount: 5000 });
    const e = orderEconomics({ type: 'intl', currency: 'USD' }, cfg);
    expect(e.buyerPays).toBeCloseTo(10319.0, 2);
    expect(e.feeOrGap).toBeCloseTo(5319.0, 2);
    expect(e.margin).toBeCloseTo(3755.07, 2);
  });

  it('international EUR', () => {
    expect(intlQuote('EUR', cfg).buyerPays).toBe(15);
    const e = orderEconomics({ type: 'intl', currency: 'EUR' }, cfg);
    expect(e.buyerPays).toBeCloseTo(9839.35, 2);
    expect(e.feeOrGap).toBeCloseTo(4839.35, 2);
    expect(e.margin).toBeCloseTo(3339.2, 2);
  });

  it('international USD with a 5% exchange loss', () => {
    const e = orderEconomics({ type: 'intl', currency: 'USD' }, { ...cfg, usdFxLossPct: 5 });
    expect(e.margin).toBeCloseTo(3292.78, 2);
  });

  it('blended margin and payback', () => {
    expect(blendedMargin(cfg)).toBeCloseTo(1234.06, 2);
    expect(payback(cfg).month).toBe(8);
  });

  it('intermediate values for P = 1,000 and USD', () => {
    const local = orderEconomics({ type: 'local', parishPrice: 1000 }, cfg);
    expect(local.collection).toBeCloseTo(28.75, 2);
    expect(local.withdrawal).toBeCloseTo(20.0, 2);
    expect(local.payout).toBeCloseTo(15.3, 2);
    expect(local.whatsapp).toBeCloseTo(15.11, 2);

    const usd = orderEconomics({ type: 'intl', currency: 'USD' }, cfg);
    expect(usd.collection).toBeCloseTo(1073.18, 2);
    expect(usd.transfer).toBeCloseTo(277.37, 2);
    expect(usd.payout).toBeCloseTo(76.5, 2);
    expect(usd.withdrawal).toBeCloseTo(100.0, 2);
    expect(usd.refundLoss).toBeCloseTo(21.77, 2);
  });
});

describe('pricing engine: rules and edge cases', () => {
  it('payback over the spec table (orders a month x local share)', () => {
    const at = (ordersMonth: number, localSharePct: number) =>
      payback({ ...cfg, ordersMonth, localSharePct }).month;
    expect([at(50, 70), at(100, 70), at(200, 70), at(500, 70)]).toEqual([23, 12, 8, 5]);
    expect(at(50, 90)).toBe(54);
    expect(at(200, 90)).toBe(14);
  });

  it('reports "never" when payback is beyond 120 months', () => {
    expect(payback({ ...cfg, ordersMonth: 1 }).month).toBeNull();
  });

  it('rejects an international currency other than EUR or USD', () => {
    expect(() => intlQuote('XAF', cfg)).toThrow();
    expect(() => intlQuote('GBP', cfg)).toThrow();
  });

  it('refuses a config whose buyer price exceeds its ceiling', () => {
    expect(validatePricingConfig(cfg)).toEqual([]);
    expect(validatePricingConfig({ ...cfg, intlPriceEur: 18.5 })).toHaveLength(1);
    expect(validatePricingConfig({ ...cfg, intlPriceUsd: 21 })).toHaveLength(1);
  });

  it('rounds half up to whole francs or cents', () => {
    expect(roundMoney(2298.85, 'XAF')).toBe(2299);
    expect(roundMoney(2298.5, 'XAF')).toBe(2299);
    expect(roundMoney(2298.49, 'XAF')).toBe(2298);
    expect(roundMoney(2.675, 'EUR')).toBe(2.68);
    expect(roundMoney(17, 'USD')).toBe(17);
  });
});
