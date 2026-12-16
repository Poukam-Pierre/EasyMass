import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { Currency, PaymentMethod } from '@prisma/client';
import { DEFAULT_PRICING_CONFIG } from '../pricing/pricing-engine';
import { PaymentService } from './payment.service';

/** Checkout pricing through PaymentService.previewCheckout, which runs the
 * same resolveCheckoutPricing as a real checkout, with the mass lookup and
 * the pricing settings stubbed. */
describe('checkout pricing', () => {
  const masses = [
    { massId: 'm800', price: 800, parishId: 'p1', status: 'OPEN' },
    { massId: 'm1999', price: 1999, parishId: 'p1', status: 'OPEN' },
    { massId: 'm5000', price: 5000, parishId: 'p1', status: 'OPEN' },
    { massId: 'mAsleep', price: 3000, parishId: 'p2', status: 'OPEN' },
  ];
  const massService = {
    findManyByIds: jest.fn(async (ids: string[]) =>
      masses.filter((m) => ids.includes(m.massId))
    ),
  };
  const pricingService = { getConfig: jest.fn(async () => DEFAULT_PRICING_CONFIG) };
  const parishes: Record<string, { isBlocked: boolean }> = {
    p1: { isBlocked: false },
    p2: { isBlocked: true },
  };
  const prismaService = {
    parish: {
      findUnique: jest.fn(
        async ({ where }: { where: { parishId: string } }) => parishes[where.parishId] ?? null
      ),
    },
  };

  // Positional constructor arguments, see PaymentService.
  const service = new (PaymentService as unknown as new (...args: unknown[]) => PaymentService)(
    {}, {}, {}, massService, prismaService, pricingService, {}, {}, {}, {}, {}
  );

  it('prices a local (XAF) order as parish price + fee, rounded to whole francs', async () => {
    const preview = await service.previewCheckout(['m800', 'm1999', 'm5000'], Currency.XAF);
    expect(preview.items).toEqual([
      { massId: 'm800', basePrice: 800, fee: 150, total: 950, parishAmount: 800 },
      // 1999 + 299.85 = 2298.85, charged as 2299.
      { massId: 'm1999', basePrice: 1999, fee: 300, total: 2299, parishAmount: 1999 },
      { massId: 'm5000', basePrice: 5000, fee: 750, total: 5750, parishAmount: 5000 },
    ]);
    expect(preview.grandTotal).toBe(950 + 2299 + 5750);
  });

  it.each([
    [Currency.EUR, 15],
    [Currency.USD, 17],
  ])('prices an international (%s) order at the fixed price, whatever the parish price', async (currency, price) => {
    const preview = await service.previewCheckout(['m800', 'm5000'], currency);
    for (const item of preview.items) {
      expect(item).toMatchObject({ basePrice: price, fee: 0, total: price, parishAmount: 5000 });
    }
    expect(preview.grandTotal).toBe(2 * price);
  });

  it('refuses masses of a blocked or sleeping parish, e.g. left in a cart', async () => {
    await expect(service.previewCheckout(['mAsleep'], Currency.XAF)).rejects.toMatchObject({
      message: 'parishNotTakingOrders',
    });
  });

  it('refuses a currency that is neither local nor international', async () => {
    await expect(service.previewCheckout(['m800'], Currency.GBP)).rejects.toBeInstanceOf(
      UnprocessableEntityException
    );
  });

  it.each([
    [PaymentMethod.MOBILE_MONEY, Currency.EUR],
    [PaymentMethod.PAYPAL, Currency.XAF],
  ])('refuses to pay with %s in %s', async (paymentMethod, currency) => {
    await expect(
      service.handlePayment({
        believerInfo: { name: 'A', phone: '+237600000000' },
        massInfos: [{ id: 'm800', intension: 'x' }],
        paymentInfo: { currency, paymentMethod, phone: '+237600000000' },
      } as never)
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
