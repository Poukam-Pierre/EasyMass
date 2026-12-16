import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  DEFAULT_CASHOUT_GRIDS,
  DEFAULT_PRICING_CONFIG,
} from '../pricing/pricing-engine';
import { PaymentService } from './payment.service';

jest.mock('../common/user.utils', () => ({
  // Password re-check passes; the parish comes from the test's stub.
  verifyCurrentPassword: jest.fn(async () => undefined),
  resolveParishForUser: jest.fn(async () => currentParish),
}));

const MTN_NUMBER = '+237670000000';
const ORANGE_NUMBER = '+237690000000';

let currentParish: Record<string, unknown>;

/** A parish withdrawal with the platform paying the cash-out fee:
 * NotchPay, the ledger and the settings are stubbed. */
describe('parish withdrawal pays the cash-out fee', () => {
  const ledger: { transactionType: string; ownerType: string; amount: number }[] = [];
  const transactionsService = {
    getCurrentBalance: jest.fn(async () => 200_000),
    createWithBalance: jest.fn(async (_tx: unknown, row: (typeof ledger)[number]) => {
      ledger.push(row);
    }),
  };
  const prismaService = {
    // The parish already has a NotchPay recipient, so none is created.
    parish: { findUnique: jest.fn(async () => ({ receiverId: 'rcp_1' })) },
    runSerializableTransaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn({})),
  };
  const pricingService = {
    getConfig: jest.fn(async () => DEFAULT_PRICING_CONFIG),
    getCashoutGrid: jest.fn(async (operator: 'MTN' | 'ORANGE') => DEFAULT_CASHOUT_GRIDS[operator]),
  };
  // Positional constructor arguments, see PaymentService.
  const service = new (PaymentService as unknown as new (...args: unknown[]) => PaymentService)(
    {}, transactionsService, {}, {}, prismaService, pricingService, {}, {}, {}, {}, {}
  );

  const fetchMock = jest.fn();
  const user = { id: 'u1', role: 'PARISH' as never };

  beforeAll(() => {
    process.env.NOTCH_PUBLIC_KEY = 'pk';
    process.env.NOTCH_PRIVATE_KEY = 'sk';
    global.fetch = fetchMock as never;
  });

  beforeEach(() => {
    ledger.length = 0;
    fetchMock.mockReset().mockResolvedValue({
      json: async () => ({
        code: 201,
        status: 'Accepted',
        transfer: { reference: 'trf_1', amounts: { fee: 150 } },
      }),
    });
  });

  const parish = (payoutNumber: string) => ({
    parishId: 'p1',
    payoutNumber,
    payoutBlocked: false,
  });

  const sentAmount = () => JSON.parse(fetchMock.mock.calls[0][1].body).amount;

  it.each([
    [MTN_NUMBER, 10_000, 10_126, 126],
    [ORANGE_NUMBER, 10_000, 10_106, 106],
    [MTN_NUMBER, 100_000, 101_219, 1_219],
    [ORANGE_NUMBER, 100_000, 101_015, 1_015],
  ])('payout to %s of %d sends %d, the platform paying %d', async (number, amount, send, fee) => {
    currentParish = parish(number);
    const result = await service.withdrawMoney(user, amount, 'pw');

    expect(sentAmount()).toBe(send);
    expect(result).toMatchObject({ amount, sent: send, cashoutFee: fee });
    // The parish is debited what it asked for; both fees are the platform's.
    expect(ledger).toEqual([
      expect.objectContaining({ transactionType: 'WITHDRAWAL', ownerType: 'PARISH', amount: -amount }),
      expect.objectContaining({ transactionType: 'CASHOUT_FEE', ownerType: 'ADMIN', amount: -fee }),
      expect.objectContaining({ transactionType: 'PAYOUT_FEE', ownerType: 'ADMIN', amount: -150 }),
    ]);
  });

  it('refuses a withdrawal below the 10,000 XAF minimum, before calling NotchPay', async () => {
    currentParish = parish(MTN_NUMBER);
    await expect(service.withdrawMoney(user, 9_999, 'pw')).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses more than one cash-out allows (495,996 XAF), before calling NotchPay', async () => {
    currentParish = parish(ORANGE_NUMBER);
    transactionsService.getCurrentBalance.mockResolvedValueOnce(1_000_000);
    await expect(service.withdrawMoney(user, 495_997, 'pw')).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the balance against the amount asked, not the amount sent', async () => {
    currentParish = parish(MTN_NUMBER);
    transactionsService.getCurrentBalance.mockResolvedValueOnce(10_000);
    await service.withdrawMoney(user, 10_000, 'pw');
    expect(sentAmount()).toBe(10_126);
  });

  it('previews the limits and the problem without throwing', async () => {
    currentParish = parish(MTN_NUMBER);
    await expect(service.previewWithdrawal(user, 5_000)).resolves.toMatchObject({
      send: null,
      problem: 'withdrawalBelowMinimum',
      minWithdrawal: 10_000,
      maxWithdrawal: 495_996,
    });
    await expect(service.previewWithdrawal(user, 50_000)).resolves.toMatchObject({
      operator: 'MTN',
      send: 50_612,
      cashoutFee: 612,
      problem: null,
    });
  });

  it('tells a blocked (or sleeping) parish first, in the quote and on submit', async () => {
    currentParish = { ...parish(MTN_NUMBER), payoutBlocked: true };
    // Even for an amount below the minimum, the block is what it hears.
    await expect(service.previewWithdrawal(user, 5_000)).resolves.toMatchObject({
      send: null,
      problem: 'withdrawalBlocked',
    });
    await expect(service.withdrawMoney(user, 5_000, 'pw')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.withdrawMoney(user, 20_000, 'pw')).rejects.toMatchObject({
      message: 'withdrawalBlocked',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a blocked parish without a payout number still hears about the block', async () => {
    currentParish = { parishId: 'p1', payoutNumber: null, payoutBlocked: true };
    await expect(service.previewWithdrawal(user, 20_000)).resolves.toMatchObject({
      problem: 'withdrawalBlocked',
    });
  });
});
