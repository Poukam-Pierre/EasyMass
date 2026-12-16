import {
  CashoutFeeBand,
  DEFAULT_CASHOUT_GRIDS,
  cashoutFee,
  cashoutGrossUp,
  maxCashoutRequest,
  validateCashoutGrid,
} from './pricing-engine';

const { MTN, ORANGE } = DEFAULT_CASHOUT_GRIDS;

/** Example rows of the MTN / Orange grids (13 Dec 2026). */
describe('cash-out fee grids match the published examples', () => {
  it.each([
    [5000, 64], [10000, 124], [50000, 604], [100000, 1204], [115000, 1384],
    [200000, 2404], [250000, 3004], [330000, 3964], [335000, 4004], [500000, 4004],
  ])('MTN %d -> %d', (amount, fee) => expect(cashoutFee(amount, MTN)).toBe(fee));

  it.each([
    [5000, 54], [10000, 104], [50000, 504], [100000, 1004], [115000, 1154],
    [200000, 2004], [250000, 2504], [395000, 3954], [400000, 4004], [500000, 4004],
  ])('Orange %d -> %d', (amount, fee) => expect(cashoutFee(amount, ORANGE)).toBe(fee));

  it('band edges', () => {
    expect(cashoutFee(4166, MTN)).toBe(54);
    expect(cashoutFee(4167, MTN)).toBe(55); // 1.2% of 4,167 + 4 = 54.004, rounded up
    expect(cashoutFee(333332, MTN)).toBe(4004);
    expect(cashoutFee(4999, ORANGE)).toBe(54);
    expect(cashoutFee(399999, ORANGE)).toBe(4004);
    expect(cashoutFee(500001, MTN)).toBeNull();
    expect(cashoutFee(99, MTN)).toBeNull();
  });
});

describe('cashoutGrossUp', () => {
  it.each([
    [MTN, 10000, 10126, 126],
    [ORANGE, 10000, 10106, 106],
    [MTN, 100000, 101219, 1219],
    [ORANGE, 100000, 101015, 1015],
    [MTN, 330000, 334004, 4004],
    [ORANGE, 330000, 333338, 3338],
    [MTN, 495996, 500000, 4004],
    [ORANGE, 495996, 500000, 4004],
  ])('sends what leaves the parish exactly the amount asked', (grid, amount, send, fee) => {
    expect(cashoutGrossUp(amount, grid)).toEqual({ send, fee });
  });

  it('never leaves the parish short, and never sends a franc more than needed', () => {
    for (const grid of [MTN, ORANGE]) {
      for (let amount = 10000; amount <= 495996; amount += 997) {
        const { send } = cashoutGrossUp(amount, grid) as { send: number };
        expect(send - (cashoutFee(send, grid) as number)).toBeGreaterThanOrEqual(amount);
        const oneLess = cashoutFee(send - 1, grid);
        expect(oneLess === null || send - 1 - oneLess < amount).toBe(true);
      }
    }
  });

  it('refuses an amount above the largest single cash-out', () => {
    expect(maxCashoutRequest(MTN)).toBe(495996);
    expect(maxCashoutRequest(ORANGE)).toBe(495996);
    expect(cashoutGrossUp(495997, MTN)).toBeNull();
    expect(cashoutGrossUp(495997, ORANGE)).toBeNull();
  });
});

describe('validateCashoutGrid', () => {
  it('accepts the published grids', () => {
    expect(validateCashoutGrid(MTN)).toEqual([]);
    expect(validateCashoutGrid(ORANGE)).toEqual([]);
  });

  it('rejects gaps, overlaps, fractions and negative fees', () => {
    const gap: CashoutFeeBand[] = [{ ...MTN[0] }, { ...MTN[1], from: 4200 }];
    expect(validateCashoutGrid(gap)).toHaveLength(1);
    const overlap: CashoutFeeBand[] = [{ ...MTN[0] }, { ...MTN[1], from: 4000 }];
    expect(validateCashoutGrid(overlap)).toHaveLength(1);
    expect(validateCashoutGrid([{ from: 1.5, to: 10, pct: 0, fixed: 1 }])).toHaveLength(1);
    expect(validateCashoutGrid([{ from: 1, to: 10, pct: -1, fixed: 1 }])).toHaveLength(1);
    expect(validateCashoutGrid([])).toHaveLength(1);
  });
});

describe('the migration seeds the published grids', () => {
  it('matches DEFAULT_CASHOUT_GRIDS', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { readFileSync } = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { join } = require('path');
    const sql: string = readFileSync(
      join(__dirname, '../prisma/migrations/20261213150000_cashout_fees/migration.sql'),
      'utf8'
    );
    const seeded = Object.fromEntries(
      [...sql.matchAll(/\('(mtn|orange)', '(\[.*?\])'/g)].map(([, op, json]) => [
        op.toUpperCase(),
        JSON.parse(json),
      ])
    );
    expect(seeded).toEqual(DEFAULT_CASHOUT_GRIDS);
  });
});
