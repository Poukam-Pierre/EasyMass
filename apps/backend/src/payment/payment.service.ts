import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createId } from '@paralleldrive/cuid2';
import {
  Currency,
  Mass,
  MobileOperator,
  PaymentAudiAction,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { ParishService } from '../parish/parish.service';
import {
  CreateTransactionDto,
  MassInfoDto,
  PaymentInfoDto,
} from './dto/create-transaction.dto';
import { TransactionsService } from '../transactions/transactions.service';
import { BelieverService } from '../believer/believer.service';
import { MassService } from '../mass/mass.service';
import { PrismaService } from '../prisma/prisma.service';
import { PricingService } from '../pricing/pricing.service';
import {
  cashoutGrossUp,
  intlQuote,
  isIntlCurrency,
  localQuote,
  maxCashoutRequest,
  roundMoney,
} from '../pricing/pricing-engine';
import { CurrencyConversionService } from '../currency-conversion/currency-conversion.service';
import {
  resolveParishForUser,
  verifyCurrentPassword,
} from '../common/user.utils';
import { BASE_CURRENCY, PLATFORM_OWNER_ID } from '../common/constants';
import { notchPayHeaders } from './notchpay';
import {
  toLocalCameroonNumber,
  validatePhoneNumber,
} from '@easy-messe/libs/utils';
import { PaypalService } from './paypal.service';
import { SmsService } from '../sms/sms.service';
import { MailService } from '../mail/mail.service';
import { InvoiceDetails, PdfService } from '../pdf/pdf.service';

type InvoicePayments = Prisma.PaymentGetPayload<{
  include: {
    believer: true;
    massOrder: { include: { mass: { include: { parish: true } } } };
  };
}>[];

/** One resolved line item in a checkout — massInfo carries the client's
 * legitimate input (which mass, its intension text); total is the
 * server-computed amount the buyer pays for that mass, and parishAmount
 * the XAF the parish is owed for it. */
interface CheckoutItem {
  massInfo: MassInfoDto;
  total: number;
  parishAmount: number;
}

/** One mass's resolved pricing in a given currency — shared shape between
 * the real checkout (handlePayment) and the read-only preview
 * (previewCheckout). */
interface PricedMassItem {
  massId: string;
  /** The parish price (local) or the fixed price (international), in the
   * checkout currency. */
  basePrice: number;
  /** The platform fee on top of basePrice; 0 for an international order,
   * whose fixed price is all-in. */
  fee: number;
  /** What the buyer pays, rounded to the currency's smallest unit. */
  total: number;
  /** XAF the parish receives for this mass. */
  parishAmount: number;
}

/** validatePhoneNumber's result (0 = MTN, 1 = Orange) → NotchPay channel. */
const NOTCH_MOBILE_MONEY_CHANNELS: Record<number, string> = {
  0: 'cm.mtn',
  1: 'cm.orange',
};

/** validatePhoneNumber's result → whose cash-out fee grid applies. */
const MOBILE_OPERATORS: Record<number, MobileOperator> = {
  0: MobileOperator.MTN,
  1: MobileOperator.ORANGE,
};

/** The NotchPay channel for a payout number — both the recipient and every
 * transfer to it must name it, and NotchPay rejects the generic
 * "cm.mobile", so it's derived from the number's prefix with the same MTN/
 * Orange detection the apps use. Throws if the number is neither. */
function mobileMoneyChannel(payoutNumber: string): {
  channel: string;
  localNumber: string;
  operator: MobileOperator;
} {
  const localNumber = toLocalCameroonNumber(payoutNumber);
  const network = validatePhoneNumber(localNumber);
  const channel = NOTCH_MOBILE_MONEY_CHANNELS[network];
  const operator = MOBILE_OPERATORS[network];
  if (!channel) {
    throw new BadRequestException('withdrawalRecipientFailed', {
      cause: new Error(),
      description:
        'The payout number is not a Cameroon MTN or Orange mobile money number.',
    });
  }
  return { channel, localNumber, operator };
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly parishService: ParishService,
    private readonly transactionsService: TransactionsService,
    private readonly believerService: BelieverService,
    private readonly massService: MassService,
    private readonly prismaService: PrismaService,
    private readonly pricingService: PricingService,
    private readonly currencyConversionService: CurrencyConversionService,
    private readonly paypalService: PaypalService,
    private readonly smsService: SmsService,
    private readonly mailService: MailService,
    private readonly pdfService: PdfService
  ) {}

  /** One PaymentAudit row per paymentId, recording the status it just
   * moved to. changedByUserId is null for every gateway/system-driven
   * transition (checkout creation, webhook confirmation, the
   * reconciliation cron) — only withdraw/refund have a real actor to
   * attribute (see refundPayment). Accepts either the plain PrismaService
   * or a transaction client so callers already inside a $transaction can
   * write the audit atomically with the status change itself. */
  private async recordPaymentAudits(
    client: PrismaService | Prisma.TransactionClient,
    paymentIds: string[],
    status: PaymentStatus,
    action: PaymentAudiAction,
    changedByUserId: string | null = null
  ) {
    if (paymentIds.length === 0) return;
    await client.paymentAudit.createMany({
      data: paymentIds.map((paymentId) => ({
        paymentId,
        status,
        paymentAudiAction: action,
        changedByUserId,
      })),
    });
  }

  /** Looks up which Payments sharing `referenceId` are currently in
   * `status`, for audit purposes right after an updateMany — Prisma's
   * updateMany only returns a count, not the affected rows' ids. */
  private async findPaymentIdsByReference(
    referenceId: string,
    status: PaymentStatus
  ): Promise<string[]> {
    const rows = await this.prismaService.payment.findMany({
      where: { referenceId, status },
      select: { paymentId: true },
    });
    return rows.map((r) => r.paymentId);
  }

  /**
   * "Collect" step — validates the checkout, creates the Believer, one
   * MassOrder per mass, and one Payment per MassOrder with status
   * INITIATED (all sharing one reference — our own, for NotchPay; PayPal's
   * order id, patched in right after createOrder returns it, since PayPal
   * doesn't take a caller-supplied order id). Only then calls the gateway,
   * and flips those rows to PENDING once the gateway has actually accepted
   * the checkout. Payment.status is the lifecycle record itself
   * (INITIATED -> PENDING -> COMPLETED/FAILED/EXPIRED/REFUNDED), so a
   * checkout that's never confirmed still leaves a real, queryable trace
   * instead of vanishing — see finalizeCheckout.
   */
  async handlePayment(handlePaymentDto: CreateTransactionDto): Promise<string> {
    const { believerInfo, massInfos, paymentInfo } = handlePaymentDto;

    // Local orders (XAF) are paid by mobile money and international ones
    // (EUR/USD) through PayPal; any other pairing would charge a price
    // computed for the other order type.
    const isLocal = paymentInfo.currency === BASE_CURRENCY;
    const methodMatches =
      paymentInfo.paymentMethod === PaymentMethod.MOBILE_MONEY
        ? isLocal
        : paymentInfo.paymentMethod === PaymentMethod.PAYPAL
          ? isIntlCurrency(paymentInfo.currency)
          : true;
    if (!methodMatches) {
      throw new BadRequestException(
        `${paymentInfo.paymentMethod} cannot be used to pay in ${paymentInfo.currency}.`
      );
    }

    const { pricedItems, grandTotal } = await this.resolveCheckoutPricing(
      massInfos.map((m) => m.id),
      paymentInfo.currency
    );
    const items: CheckoutItem[] = massInfos.map((massInfo, index) => ({
      massInfo,
      total: pricedItems[index].total,
      parishAmount: pricedItems[index].parishAmount,
    }));

    // Our own reference, generated up front — passed to NotchPay directly
    // as `reference`. PayPal generates its own order id instead, so its
    // Payment rows get this overwritten right after createOrder returns
    // (see initiatePaypalCheckout).
    const reference = createId();

    // Explicit timeout — Prisma's default interactive-transaction ceiling is
    // 5000ms, and the loop below does two sequential round trips per mass in
    // the checkout (MassOrder + Payment), which a multi-mass cart on a
    // cold/remote connection (e.g. Neon scaling up from idle) can exceed,
    // aborting an otherwise-successful checkout. 15000ms matches the default
    // already used by runSerializableTransaction elsewhere in this file.
    // SERIALIZABLE isolation isn't needed here — this is pure inserts, not a
    // read-then-write-based-on-a-shared-value pattern.
    const paymentIds = await this.prismaService.$transaction(async (tx) => {
      const believer = await tx.believer.create({
        data: {
          fullName: believerInfo.name,
          phone: believerInfo.phone,
          email: believerInfo.email,
        },
      });

      const ids: string[] = [];
      for (const { massInfo, total, parishAmount } of items) {
        const massOrder = await tx.massOrder.create({
          data: {
            intension: massInfo.intension,
            price: total,
            currency: paymentInfo.currency,
            parishAmount,
            anonymous: massInfo.anonymous ?? false,
            orderByBeliever: { connect: { believerId: believer.believerId } },
            mass: { connect: { massId: massInfo.id } },
          },
        });

        const payment = await tx.payment.create({
          data: {
            amount: total,
            paymentMethod: paymentInfo.paymentMethod,
            status: 'INITIATED',
            currency: paymentInfo.currency,
            referenceId: reference,
            believer: { connect: { believerId: believer.believerId } },
            massOrder: { connect: { massOrderId: massOrder.massOrderId } },
          },
        });
        ids.push(payment.paymentId);
      }

      await this.recordPaymentAudits(
        tx,
        ids,
        PaymentStatus.INITIATED,
        PaymentAudiAction.CREATED
      );

      return ids;
    }, { timeout: 15000 });

    try {
      let checkoutUrl: string;
      switch (paymentInfo.paymentMethod) {
        case PaymentMethod.PAYPAL:
          checkoutUrl = await this.initiatePaypalCheckout(
            items,
            paymentInfo,
            paymentIds
          );
          break;
        case PaymentMethod.MOBILE_MONEY:
          checkoutUrl = await this.initiateNotchPayCheckout(
            paymentInfo,
            reference,
            grandTotal,
            paymentIds
          );
          break;
        default:
          throw new UnprocessableEntityException(
            `Payment method ${paymentInfo.paymentMethod} is not yet supported.`
          );
      }

      // The gateway has now actually accepted the checkout — genuinely
      // awaiting the customer's action on its side.
      await this.prismaService.payment.updateMany({
        where: { paymentId: { in: paymentIds }, status: 'INITIATED' },
        data: { status: 'PENDING' },
      });
      await this.recordPaymentAudits(
        this.prismaService,
        paymentIds,
        PaymentStatus.PENDING,
        PaymentAudiAction.UPDATED
      );

      this.logger.log(
        `Checkout ${reference} started: ${paymentInfo.paymentMethod}, ${items.length} mass(es), ${grandTotal} ${paymentInfo.currency}`
      );
      return checkoutUrl;
    } catch (error) {
      this.logger.warn(
        `Checkout ${reference} failed to start (${
          paymentInfo.paymentMethod
        }): ${error?.message ?? error}`
      );
      // The gateway rejected the checkout outright (or we refused to even
      // ask, e.g. unsupported method) — mark FAILED rather than leaving
      // these rows stuck INITIATED for a reconciliation job to eventually
      // find.
      await this.prismaService.payment.updateMany({
        where: { paymentId: { in: paymentIds }, status: 'INITIATED' },
        data: { status: 'FAILED' },
      });
      await this.recordPaymentAudits(
        this.prismaService,
        paymentIds,
        PaymentStatus.FAILED,
        PaymentAudiAction.UPDATED
      );
      throw error;
    }
  }

  /**
   * Shared by handlePayment (real checkout) and previewCheckout (read-only,
   * no side effects) — validates the mass batch and prices each mass with
   * the pricing engine (src/pricing/pricing-engine.ts) and the settings in
   * force. Never trust a client-submitted price (see CreateTransactionDto).
   *
   * - XAF is a local order: the parish price (Mass.price) plus the
   *   platform fee; the parish receives its price.
   * - EUR/USD is an international order: the fixed price, whatever the
   *   parish, all-in; the parish receives the fixed intlParishAmount.
   */
  private async resolveCheckoutPricing(
    massIds: string[],
    currency: Currency
  ): Promise<{ pricedItems: PricedMassItem[]; grandTotal: number }> {
    const masses = await this.massService.findManyByIds(massIds);
    const massById = new Map(masses.map((m) => [m.massId, m]));
    if (massIds.some((id) => !massById.has(id))) {
      throw new NotFoundException('One or more masses no longer exist.');
    }

    // All masses in one checkout must belong to the same parish — the
    // ledger attribution in finalizeCheckout assumes a single owner per
    // batch.
    if (new Set(masses.map((m) => m.parishId)).size > 1) {
      throw new BadRequestException(
        'A single checkout cannot span multiple parishes.'
      );
    }

    // Re-checked here, server-side, at the moment of pricing — the
    // scheduler's sweep only flips OPEN->CLOSED once a minute, so without
    // this a checkout (or its preview) could still start right at that
    // boundary. Once initiated, a Mass closing underneath an in-flight
    // gateway attempt is NOT re-checked at confirmation (finalizeCheckout)
    // — by then money may have already moved, and rejecting a successful
    // charge would be worse than honoring it a few minutes late.
    if (masses.some((m) => m.status !== 'OPEN')) {
      throw new BadRequestException(
        'Ordering has closed for one or more of these masses.'
      );
    }

    // A blocked (or sleeping) parish is hidden from believers, but its
    // masses could still be sitting in a cart from before — refuse them
    // here so nobody pays a parish that is no longer taking orders.
    const parish =
      masses.length > 0
        ? await this.prismaService.parish.findUnique({
            where: { parishId: masses[0].parishId },
            select: { isBlocked: true },
          })
        : null;
    if (masses.length > 0 && (!parish || parish.isBlocked)) {
      throw new BadRequestException('parishNotTakingOrders', {
        cause: new Error(),
        description: 'This parish is no longer taking orders.',
      });
    }

    if (currency !== BASE_CURRENCY && !isIntlCurrency(currency)) {
      throw new UnprocessableEntityException('priceNotAvailableInCurrency', {
        cause: new Error(),
        description: `Masses are sold in ${BASE_CURRENCY}, EUR or USD, not ${currency}.`,
      });
    }

    const cfg = await this.pricingService.getConfig();
    const pricedItems: PricedMassItem[] = massIds.map((massId) => {
      if (isIntlCurrency(currency)) {
        const { buyerPays, parishAmount } = intlQuote(currency, cfg);
        const total = roundMoney(buyerPays, currency);
        return { massId, basePrice: total, fee: 0, total, parishAmount };
      }
      // findManyByIds returned every id, checked above.
      const { price } = massById.get(massId) as Mass;
      const { buyerPays } = localQuote(price, cfg);
      const total = roundMoney(buyerPays, currency);
      return { massId, basePrice: price, fee: total - price, total, parishAmount: price };
    });
    const grandTotal = roundMoney(
      pricedItems.reduce((sum, item) => sum + item.total, 0),
      currency
    );

    return { pricedItems, grandTotal };
  }

  /** Read-only price preview — no Believer/MassOrder/Payment rows, no
   * gateway call. Lets the frontend show a "friendly UI price" in the
   * payer's chosen currency before they commit to a PayPal/mobile-money
   * request, using the exact same pricing logic the real checkout uses so
   * the preview always matches what gets charged (and later invoiced). */
  async previewCheckout(
    massIds: string[],
    currency: Currency
  ): Promise<{
    items: PricedMassItem[];
    grandTotal: number;
    currency: Currency;
  }> {
    const { pricedItems, grandTotal } = await this.resolveCheckoutPricing(
      massIds,
      currency
    );
    return { items: pricedItems, grandTotal, currency };
  }

  private async initiateNotchPayCheckout(
    paymentInfo: PaymentInfoDto,
    reference: string,
    amount: number,
    paymentIds: string[]
  ): Promise<string> {
    const callbackUrl = process.env.FRONTEND_CHECKOUT_RETURN_URL;
    if (!callbackUrl) {
      throw new UnprocessableEntityException(
        'FRONTEND_CHECKOUT_RETURN_URL is not configured — required to build the NotchPay callback URL.'
      );
    }

    const optionPaymentInit = {
      method: 'POST',
      headers: notchPayHeaders(),
      body: JSON.stringify({
        amount,
        currency: paymentInfo.currency,
        description: 'Mass offering payment',
        email: 'poukamtech@gmail.com',
        reference,
        // Tags which channel the frontend's fallback checkout-return page
        // should say the confirmation SMS is coming through — NotchPay
        // redirects the browser straight back here itself (unlike PayPal,
        // which returns through our own /paypal/return controller first),
        // so this is the only way to pass that along for this method.
        callback: `${callbackUrl}?method=mobile_money`,
      }),
    };

    try {
      const paymentInit = await fetch(
        'https://api.notchpay.co/payments',
        optionPaymentInit
      ).then((response) => response.json());

      if (Number(paymentInit.code) === 201 && paymentInit.status === 'Accepted') {
        // NotchPay assigns its own transaction reference (e.g.
        // "trx.xxx"), distinct from the `reference` we sent (which comes
        // back as transaction.merchant_reference/trxref instead). Both the
        // webhook and GET /payments/:reference only resolve against
        // NotchPay's own reference — swap it in for the temporary one
        // generated in handlePayment, same as initiatePaypalCheckout does
        // for PayPal's order id.
        await this.prismaService.payment.updateMany({
          where: { paymentId: { in: paymentIds } },
          data: { referenceId: paymentInit.transaction.reference },
        });
        // From here on the payment is tracked by NotchPay's reference.
        this.logger.log(
          `Checkout ${reference} is NotchPay payment ${paymentInit.transaction.reference}`
        );
        return paymentInit.authorization_url;
      }

      this.logger.warn(
        `NotchPay refused checkout ${reference}: ${JSON.stringify(paymentInit)}`
      );
      throw new UnprocessableEntityException(
        'Payment initialization was not accepted.'
      );
    } catch (error) {
      throw new UnprocessableEntityException(error);
    }
  }

  private async initiatePaypalCheckout(
    items: CheckoutItem[],
    paymentInfo: PaymentInfoDto,
    paymentIds: string[]
  ): Promise<string> {
    const appBaseUrl = process.env.APP_PUBLIC_URL?.replace(/\/+$/, '');
    if (!appBaseUrl) {
      throw new UnprocessableEntityException(
        'APP_PUBLIC_URL is not configured — required to build PayPal return/cancel URLs.'
      );
    }

    const { orderId, approveUrl } = await this.paypalService.createOrder(
      items.map(({ massInfo, total }) => ({
        referenceId: massInfo.id,
        amount: total,
        currency: paymentInfo.currency,
      })),
      `${appBaseUrl}/api/payment/paypal/return`,
      `${appBaseUrl}/api/payment/paypal/cancel`
    );

    // PayPal generates its own order id — swap it in for the temporary
    // reference generated in handlePayment, since the return/webhook
    // handlers only ever get PayPal's order id back, never ours.
    await this.prismaService.payment.updateMany({
      where: { paymentId: { in: paymentIds } },
      data: { referenceId: orderId },
    });
    // From here on the payment is tracked by PayPal's order id.
    this.logger.log(
      `PayPal order ${orderId} created for ${paymentIds.length} payment(s)`
    );

    return approveUrl;
  }

  /**
   * Webhook handler — confirms the charge with NotchPay, then hands off to
   * finalizeCheckout to actually write the ledger.
   */
  async notifyPayment(paymentResult) {
    const {
      data: { reference },
    } = paymentResult;

    this.logger.log(`NotchPay webhook received for payment ${reference}`);
    return this.reconcileNotchPayPayment(reference);
  }

  /**
   * Re-checks one NotchPay payment's current status and, only if it has
   * moved to a terminal state since we last recorded it, updates the DB —
   * 'complete' finalizes the checkout (ledger + MassOrder/Mass side
   * effects), 'failed'/'canceled'/'expired' marks the Payment FAILED.
   * 'pending'/'processing' are left untouched: not yet terminal, so there's
   * nothing to reconcile. Shared by the webhook handler (notifyPayment,
   * reacting to one delivery) and PaymentSchedulerService's cron sweep
   * (reconciling every still-PENDING mobile-money payment as a fallback for
   * a webhook that was missed or never configured).
   */
  async reconcileNotchPayPayment(reference: string) {
    const checkPayment = {
      method: 'GET',
      headers: notchPayHeaders(),
    };

    const paymentStatus = await fetch(
      `https://api.notchpay.co/payments/${reference}`,
      checkPayment
    ).then((response) => response.json());

    const gatewayStatus = paymentStatus?.transaction?.status;

    // NotchPay's transaction.status: pending/processing/complete/failed/
    // canceled/expired — only 'complete' means money actually moved.
    if (gatewayStatus !== 'complete') {
      // A terminal negative status: mark FAILED now. 'pending'/'processing'
      // aren't terminal — leave PENDING so a later check (retried webhook
      // delivery, or the next cron sweep) can still complete it.
      if (['failed', 'canceled', 'expired'].includes(gatewayStatus)) {
        const { count } = await this.prismaService.payment.updateMany({
          where: { referenceId: reference, status: 'PENDING' },
          data: { status: 'FAILED' },
        });
        if (count > 0) {
          this.logger.warn(
            `Payment ${reference} FAILED (NotchPay status: ${gatewayStatus}), ${count} payment(s)`
          );
          const paymentIds = await this.findPaymentIdsByReference(
            reference,
            PaymentStatus.FAILED
          );
          await this.recordPaymentAudits(
            this.prismaService,
            paymentIds,
            PaymentStatus.FAILED,
            PaymentAudiAction.UPDATED
          );
        }
      }
      return {
        code: 200,
        message: `Payment not complete (status: ${gatewayStatus}); ignoring.`,
      };
    }

    return this.finalizeCheckout(reference);
  }

  /**
   * Re-checks one PayPal order's current status and, only if it's reached a
   * terminal state since we last recorded it, resolves it — the PayPal
   * counterpart to reconcileNotchPayPayment, filling the same durability gap
   * mobile money already had a cron backstop for (see
   * PaymentSchedulerService): a customer who closed the tab before the
   * return redirect completed, whose webhook was also missed or never
   * configured, otherwise leaves that Payment stuck PENDING forever even
   * though PayPal already captured the charge.
   *
   * PayPal orders have no 'pending'/'processing' distinct from "not yet
   * approved" — CREATED/SAVED/PAYER_ACTION_REQUIRED all just mean the
   * customer hasn't finished approving on PayPal's side yet, so those are
   * left untouched. APPROVED/COMPLETED delegate to handlePaypalReturn, which
   * already does the capture-then-finalize dance (capture is idempotent, so
   * this is safe even if the return/webhook handler is racing this same
   * call). VOIDED is the one terminal-negative status, handled the same way
   * failPendingPaymentsByReference already handles a cancelled checkout.
   */
  async reconcilePaypalPayment(orderId: string) {
    const order = await this.paypalService.getOrderStatus(orderId);
    const status = order?.status;

    if (status === 'VOIDED') {
      await this.failPendingPaymentsByReference(orderId);
      return {
        code: 200,
        message: `PayPal order not completed (status: ${status}).`,
      };
    }

    if (status !== 'APPROVED' && status !== 'COMPLETED') {
      return {
        code: 200,
        message: `PayPal order not yet approved (status: ${status}); ignoring.`,
      };
    }

    return this.handlePaypalReturn(orderId);
  }

  /** referenceId of every Payment of the given method still awaiting a
   * terminal status — the working set for PaymentSchedulerService's cron
   * sweep, shared by both the mobile-money (NotchPay reference) and PayPal
   * (order id) reconciliation passes. */
  async findPendingReferences(paymentMethod: PaymentMethod): Promise<string[]> {
    const pending = await this.prismaService.payment.findMany({
      where: { status: 'PENDING', paymentMethod },
      select: { referenceId: true },
    });
    return pending
      .map((p) => p.referenceId)
      .filter((referenceId): referenceId is string => !!referenceId);
  }

  /**
   * Hit by the customer's browser after approving the charge on PayPal's
   * site (application_context.return_url from initiatePaypalCheckout) —
   * no session/JWT available here, PayPal drives this redirect directly.
   * Captures the order, then hands off to finalizeCheckout. Also called
   * from handlePaypalWebhook as a durability backstop.
   */
  async handlePaypalReturn(orderId: string) {
    // Idempotent on PayPal's side — capturing an already-captured order
    // returns the existing capture instead of double-charging, so this is
    // safe to call from both the return handler and the webhook.
    const capture = await this.paypalService.captureOrder(orderId);
    if (capture.status !== 'COMPLETED') {
      await this.failPendingPaymentsByReference(orderId);
      return {
        code: 200,
        message: `PayPal order not completed (status: ${capture.status}).`,
        success: false,
      };
    }

    return this.finalizeCheckout(orderId);
  }

  /** Customer backed out on PayPal's approval page. */
  async handlePaypalCancel(orderId: string) {
    await this.failPendingPaymentsByReference(orderId);
    return { code: 200, message: 'Checkout cancelled.', success: false };
  }

  /** Shared by handlePaypalReturn (order not completed) and
   * handlePaypalCancel (customer backed out) — flips every still-PENDING
   * Payment sharing `referenceId` to FAILED and audits the change. */
  private async failPendingPaymentsByReference(referenceId: string) {
    const { count } = await this.prismaService.payment.updateMany({
      where: { referenceId, status: 'PENDING' },
      data: { status: 'FAILED' },
    });
    if (count === 0) return;
    this.logger.warn(`Payment ${referenceId} FAILED, ${count} payment(s)`);

    const paymentIds = await this.findPaymentIdsByReference(
      referenceId,
      PaymentStatus.FAILED
    );
    await this.recordPaymentAudits(
      this.prismaService,
      paymentIds,
      PaymentStatus.FAILED,
      PaymentAudiAction.UPDATED
    );
  }

  /** Durability backstop for handlePaypalReturn — covers a customer
   * closing the tab right after approving, before the return redirect
   * completes. Must verify the signature itself: this endpoint is
   * necessarily @Public() (PayPal calls it server-to-server), so signature
   * verification is what stands in for auth here. */
  async handlePaypalWebhook(
    headers: Record<string, string | undefined>,
    event: { event_type?: string; resource?: { id?: string } }
  ) {
    const verified = await this.paypalService.verifyWebhookSignature(
      headers,
      event
    );
    if (!verified) {
      throw new UnprocessableEntityException(
        'Invalid PayPal webhook signature.'
      );
    }

    this.logger.log(
      `PayPal webhook received: ${event.event_type} for order ${event.resource?.id}`
    );

    // Fires as soon as the customer approves, before capture — resource IS
    // the order object, so resource.id is the order id finalizeCheckout
    // needs, same as the return handler's `token` query param.
    if (event.event_type !== 'CHECKOUT.ORDER.APPROVED') {
      return { code: 200, message: 'Ignored event type.' };
    }

    const orderId = event.resource?.id;
    if (!orderId) {
      return { code: 200, message: 'Malformed event: no order id.' };
    }

    return this.handlePaypalReturn(orderId);
  }

  /**
   * Flips every PENDING Payment sharing `reference` to COMPLETED and writes
   * the income/platform-fee ledger split for each. Believer/MassOrder/
   * Payment already exist (created in handlePayment) — this only runs once
   * the gateway has confirmed the charge.
   *
   * The conditional updateMany (status: 'PENDING' in the where clause) is
   * the idempotency guard: only rows still PENDING get flipped, and
   * `count` tells us whether *this* call is the one that won the race —
   * a retried NotchPay webhook, or PayPal's return-redirect and webhook
   * both firing for the same order, becomes a safe no-op on the loser.
   */
  private async finalizeCheckout(reference: string) {
    // Peek at the payment currency and fetch its rate to BASE_CURRENCY
    // (XAF) BEFORE opening the transaction below — Transaction has no
    // currency column, so every ledger amount must already be in XAF
    // regardless of what currency the believer actually paid in. Doing
    // the (possibly network-bound) rate lookup up front means a hiccup on
    // that external call fails fast and lets the caller (webhook/return
    // handler) retry cleanly, instead of forcing a rollback of the
    // COMPLETED status flip that's about to happen inside the transaction
    // — the charge has already succeeded on the gateway by this point.
    const sample = await this.prismaService.payment.findFirst({
      where: { referenceId: reference },
      select: { currency: true },
    });
    if (!sample) {
      return {
        code: 200,
        message: 'Already processed or unknown reference.',
        success: false,
      };
    }
    const rateToBaseCurrency =
      await this.currencyConversionService.getRateToBaseCurrency(
        sample.currency
      );

    // Runs at SERIALIZABLE isolation (see PrismaService.runSerializableTransaction)
    // so a concurrent payment/withdrawal/refund touching the same parish or
    // platform balance can't produce a lost update — Postgres aborts one
    // side with a retryable conflict instead.
    const result = await this.prismaService.runSerializableTransaction(async (tx) => {
      const { count } = await tx.payment.updateMany({
        where: { referenceId: reference, status: 'PENDING' },
        data: { status: 'COMPLETED', paidAt: new Date() },
      });
      if (count === 0) {
        return {
          code: 200,
          message: 'Already processed.',
          success: true,
          payments: null,
        };
      }

      const payments = await tx.payment.findMany({
        where: { referenceId: reference },
        include: {
          believer: true,
          massOrder: { include: { mass: { include: { parish: true } } } },
        },
      });

      await this.recordPaymentAudits(
        tx,
        payments.map((p) => p.paymentId),
        PaymentStatus.COMPLETED,
        PaymentAudiAction.SETTLED
      );

      // A checkout started just before the ordering cutoff can settle
      // after the scheduler already emailed that mass's intentions PDF
      // (which only lists COMPLETED orders). Clearing intentionsSentAt
      // makes the next sweep re-send the full, updated PDF instead of
      // this intention never reaching the parish.
      // Deliberately unconditional (no `intentionsSentAt: not null`
      // filter): writing the row on every settle is what keeps this safe
      // against a send that's in flight right now. It row-locks the mass
      // until this transaction commits, which MassService.markIntentionsSent
      // waits on before checking for orders its PDF missed; and if that
      // send marked the mass first, this write is a serialization conflict
      // and the retried transaction clears the fresh mark instead.
      await tx.mass.updateMany({
        where: { massId: { in: payments.map((p) => p.massOrder.massId) } },
        data: { intentionsSentAt: null },
      });

      const parishId = payments[0].massOrder.mass.parishId;

      let parishBalance = await this.transactionsService.getCurrentBalance(
        tx,
        parishId,
        'PARISH'
      );
      let platformBalance = await this.transactionsService.getCurrentBalance(
        tx,
        PLATFORM_OWNER_ID,
        'ADMIN'
      );

      for (const payment of payments) {
        // The parish's ledger share is the XAF amount captured on the
        // order at checkout (its own price for a local order, the fixed
        // international amount otherwise), so a pricing change between
        // checkout and confirmation never changes what it is owed. Orders
        // placed before that was recorded fall back to the mass's price.
        const parishShare =
          payment.massOrder.parishAmount ?? payment.massOrder.mass.price;

        // The platform's fee is defined as a REMAINDER — whatever was
        // actually charged (payment.amount, in the currency the believer
        // paid in), converted to BASE_CURRENCY, minus the parish's fixed
        // share. This guarantees parishShare + platformFee always equals
        // exactly what was collected, with nothing left unaccounted for —
        // even across FX-rate drift between initiation and confirmation,
        // or a MassPrice that wasn't set as a strict conversion of
        // Mass.price. Independently recomputing a percentage+fixed fee
        // and converting both halves separately (the previous approach)
        // could leave a gap between the two; this can't.
        const totalInBaseCurrency = payment.amount * rateToBaseCurrency;
        const platformFee = totalInBaseCurrency - parishShare;

        ({ balanceAfter: parishBalance } =
          await this.transactionsService.createAtBalance(
            tx,
            {
              transactionType: 'INCOME',
              ownerId: parishId,
              ownerType: 'PARISH',
              amount: parishShare,
              payment: { connect: { paymentId: payment.paymentId } },
            },
            parishBalance
          ));

        ({ balanceAfter: platformBalance } =
          await this.transactionsService.createAtBalance(
            tx,
            {
              transactionType: 'PLATFORM_FEE',
              ownerId: PLATFORM_OWNER_ID,
              ownerType: 'ADMIN',
              amount: platformFee,
              payment: { connect: { paymentId: payment.paymentId } },
            },
            platformBalance
          ));
      }

      return { code: 200, message: 'Bill of masses ordered', success: true, payments };
    });

    // Outside the transaction and awaited-but-caught: an SMS/email hiccup
    // must never roll back a payment that already succeeded on the
    // gateway, but this is called from server-to-server webhook handlers
    // and the cron sweep (never a waiting browser request), so there's no
    // reason to leave it as an un-awaited orphaned promise either.
    if (result.payments) {
      const total = result.payments.reduce((sum, p) => sum + p.amount, 0);
      this.logger.log(
        `Payment ${reference} SETTLED: ${result.payments.length} payment(s), ${total} ${result.payments[0].currency}, parish ${result.payments[0].massOrder.mass.parishId}`
      );
      try {
        await this.sendInvoice(reference, result.payments);
      } catch (error) {
        this.logger.error(
          `Failed to send invoice for ${reference}: ${error?.message ?? error}`
        );
      }
    }

    return { code: result.code, message: result.message, success: result.success };
  }

  private buildInvoiceDetails(
    reference: string,
    payments: InvoicePayments
  ): InvoiceDetails {
    return {
      believerName: payments[0].believer.fullName,
      reference,
      paidAt: payments[0].paidAt ?? new Date(),
      lines: payments.map((p) => ({
        parishName: p.massOrder.mass.parish.name,
        massDate: p.massOrder.mass.startAt,
        intension: p.massOrder.intension,
        amount: p.amount,
        currency: p.currency,
      })),
    };
  }

  /** Dispatches the paid-checkout notification on the channel matching how
   * they paid: MOBILE_MONEY payers always have a phone (required at
   * checkout) so they get an SMS pointing at getInvoicePdf's download
   * link — a real PDF wouldn't fit in a text message, and a link is also
   * the one thing that survives them leaving the page before the gateway
   * confirms. PAYPAL payers get the same PDF emailed directly as an
   * attachment instead, if they gave an email (optional — silently skipped
   * if absent, since a missing email must never be treated as a failure). */
  private async sendInvoice(reference: string, payments: InvoicePayments) {
    const believer = payments[0].believer;
    const paymentMethod = payments[0].paymentMethod;

    if (paymentMethod === PaymentMethod.MOBILE_MONEY) {
      if (!believer.phone) return;
      const appBaseUrl = process.env.APP_PUBLIC_URL?.replace(/\/+$/, '');
      if (!appBaseUrl) {
        this.logger.error(
          'APP_PUBLIC_URL is not configured — cannot build the invoice download link for SMS.'
        );
        return;
      }
      await this.smsService.send(
        believer.phone,
        `EasyMesse: your payment was received. Download your receipt here: ${appBaseUrl}/api/payment/${reference}/invoice`
      );
      return;
    }

    if (paymentMethod === PaymentMethod.PAYPAL) {
      if (!believer.email) return;
      const pdf = await this.pdfService.generateInvoicePdf(
        this.buildInvoiceDetails(reference, payments)
      );
      await this.mailService.send({
        to: believer.email,
        subject: 'Your EasyMesse payment receipt',
        text: `Thank you for your payment. Your receipt for ${payments.length} mass(es) is attached.`,
        attachments: [{ filename: `invoice-${reference}.pdf`, content: pdf }],
      });
    }
  }

  /** Backs the public GET /payment/:reference/invoice download link — the
   * one sent by SMS to mobile-money payers, and usable as a "view online"
   * fallback for anyone else who has the reference. Regenerated on demand
   * rather than stored anywhere: invoice data is immutable once a Payment
   * is COMPLETED, so re-rendering is always correct and needs no file
   * storage. Only ever exposes a checkout that's actually COMPLETED — a
   * PENDING/FAILED reference has nothing to show yet. */
  async getInvoicePdf(reference: string): Promise<Buffer> {
    const payments = await this.prismaService.payment.findMany({
      where: { referenceId: reference, status: 'COMPLETED' },
      include: {
        believer: true,
        massOrder: { include: { mass: { include: { parish: true } } } },
      },
    });
    if (payments.length === 0) {
      throw new NotFoundException(
        'No completed payment found for this reference.'
      );
    }
    return this.pdfService.generateInvoicePdf(
      this.buildInvoiceDetails(reference, payments)
    );
  }

  /**
   * What a withdrawal of `amount` XAF would send. The platform pays the
   * parish's mobile-money cash-out fee: it sends `amount` plus the fee the
   * parish's operator (MTN or Orange, from its payout number) charges to
   * cash that out, so the parish keeps exactly `amount` in hand.
   *
   * Read-only, and reports rather than throws an amount outside the
   * limits (`problem`), so the parish's Withdraw dialog can show them as
   * it is typed. withdrawMoney refuses any `problem`.
   */
  async previewWithdrawal(requestUser: { id: string }, amount: number) {
    const parish = await resolveParishForUser(this.prismaService, requestUser.id);
    // Checked first: a blocked (or sleeping) parish can't withdraw at all,
    // so it must hear that before any amount or payout-number problem.
    if (parish.payoutBlocked) {
      const cfg = await this.pricingService.getConfig();
      return {
        parish,
        channel: null,
        operator: null,
        amount,
        send: null,
        cashoutFee: null,
        minWithdrawal: cfg.minWithdrawal,
        maxWithdrawal: null,
        problem: 'withdrawalBlocked' as const,
      };
    }
    if (!parish.payoutNumber) {
      throw new BadRequestException('withdrawalNoPayoutNumber', {
        cause: new Error(),
        description:
          'No payout number on file. Set one via PATCH /parishes/:id/payout-method first.',
      });
    }
    const { channel, operator } = mobileMoneyChannel(parish.payoutNumber);
    const [cfg, bands] = await Promise.all([
      this.pricingService.getConfig(),
      this.pricingService.getCashoutGrid(operator),
    ]);
    const grossUp = amount >= cfg.minWithdrawal ? cashoutGrossUp(amount, bands) : null;
    const problem =
      amount < cfg.minWithdrawal
        ? ('withdrawalBelowMinimum' as const)
        : !grossUp
          ? ('withdrawalAboveMaximum' as const)
          : null;
    return {
      parish,
      channel,
      operator,
      amount,
      send: grossUp?.send ?? null,
      cashoutFee: grossUp?.fee ?? null,
      minWithdrawal: cfg.minWithdrawal,
      maxWithdrawal: maxCashoutRequest(bands),
      problem,
    };
  }

  /** Parish-only — there's no priest balance to withdraw from in this MVP.
   * Uses the parish's persisted payoutNumber (set via
   * PATCH /parishes/:id/payout-method) rather than trusting a client-
   * supplied number on every call. */
  async withdrawMoney(
    requestUser: { id: string; role: UserRole },
    amount: number,
    password: string
  ) {
    await verifyCurrentPassword(this.prismaService, requestUser.id, password);

    const quote = await this.previewWithdrawal(requestUser, amount);
    if (quote.problem === 'withdrawalBlocked') {
      throw new ForbiddenException('withdrawalBlocked', {
        cause: new Error(),
        description: 'Payouts are currently blocked for this parish.',
      });
    }
    if (quote.problem) {
      throw new BadRequestException(quote.problem, {
        cause: new Error(),
        description:
          quote.problem === 'withdrawalBelowMinimum'
            ? `The smallest withdrawal is ${quote.minWithdrawal} XAF.`
            : `The largest withdrawal is ${quote.maxWithdrawal} XAF at once; make several.`,
      });
    }
    const { parish } = quote;
    // Set whenever there is no problem (see previewWithdrawal).
    const channel = quote.channel as string;
    const operator = quote.operator as MobileOperator;
    const send = quote.send as number;
    const cashoutFee = quote.cashoutFee as number;

    const currentBalance = await this.transactionsService.getCurrentBalance(
      this.prismaService,
      parish.parishId,
      'PARISH'
    );

    if (amount > currentBalance) {
      throw new BadRequestException('withdrawalInsufficientBalance', {
        cause: new Error(),
        description: `Withdrawal amount (${amount}) exceeds available balance (${currentBalance}).`,
      });
    }

    this.logger.log(
      `Withdrawal requested: parish ${parish.parishId}, ${amount} XAF; sending ${send} XAF (${operator} cash-out fee ${cashoutFee} XAF paid by the platform)`
    );

    // previewWithdrawal checked the payout number is an MTN/Orange one
    // before any NotchPay call, so none is made for a number we can't pay.
    const recipientId = await this.createOrRetreiveRecipient(
      parish.parishId,
      parish.payoutNumber as string
    );

    const optionWithdrawMoney = {
      method: 'POST',
      headers: notchPayHeaders({ granted: true }),
      body: JSON.stringify({
        recipient: recipientId,
        channel,
        amount: send,
        currency: 'XAF',
        description: 'Cash out parish money',
      }),
    };

    // Only the network call itself is wrapped — a deliberately thrown
    // HttpException below (e.g. the "not accepted" case) must propagate
    // as-is, not get caught by this same try and re-wrapped into a
    // malformed, doubly-nested exception body.
    let withdrawalData: {
      code?: number | string;
      status?: string;
      message?: string;
      errors?: Record<string, string[]>;
      transfer?: { reference?: string; amounts?: { fee?: number | string } };
    };
    try {
      withdrawalData = await fetch(
        'https://api.notchpay.co/transfers',
        optionWithdrawMoney
      ).then((response) => response.json());
    } catch (error) {
      throw new UnprocessableEntityException('withdrawalFailed', {
        cause: error instanceof Error ? error : new Error(String(error)),
        description: 'Could not reach the payment provider.',
      });
    }

    // Number(): NotchPay's `code` isn't reliably a number, and treating an
    // accepted transfer as refused would leave the money sent but the
    // parish ledger never debited.
    if (Number(withdrawalData.code) === 201 && withdrawalData.status === 'Accepted') {
      const payoutReference = withdrawalData.transfer?.reference;
      // What NotchPay charges the platform for this payout (0 in sandbox).
      // Read per transfer, never assumed — their pricing can change.
      const payoutFee = Number(withdrawalData.transfer?.amounts?.fee) || 0;
      this.logger.log(
        `NotchPay transfer accepted for parish ${
          parish.parishId
        }: ${JSON.stringify(withdrawalData)}`
      );

      // The parish is debited exactly the amount it asked for (the one the
      // balance check above validated). The cash-out fee sent on top and
      // NotchPay's own transfer fee are platform costs, recorded against
      // the platform's ledger in the same transaction.
      try {
        // Serializable so a withdrawal racing with a concurrent payment/
        // refund for the same owner can't produce a lost update on the
        // running balance (see PrismaService.runSerializableTransaction).
        await this.prismaService.runSerializableTransaction(async (tx) => {
          await this.transactionsService.createWithBalance(tx, {
            transactionType: 'WITHDRAWAL',
            ownerId: parish.parishId,
            ownerType: 'PARISH',
            amount: -Math.abs(amount),
            externalPayoutId: payoutReference,
            createdByUser: { connect: { userId: requestUser.id } },
          });
          if (cashoutFee > 0) {
            await this.transactionsService.createWithBalance(tx, {
              transactionType: 'CASHOUT_FEE',
              ownerId: PLATFORM_OWNER_ID,
              ownerType: 'ADMIN',
              amount: -Math.abs(cashoutFee),
              externalPayoutId: payoutReference,
              note: `${operator} cash-out fee on ${send} XAF sent for a ${amount} XAF withdrawal`,
              createdByUser: { connect: { userId: requestUser.id } },
            });
          }
          if (payoutFee > 0) {
            await this.transactionsService.createWithBalance(tx, {
              transactionType: 'PAYOUT_FEE',
              ownerId: PLATFORM_OWNER_ID,
              ownerType: 'ADMIN',
              amount: -Math.abs(payoutFee),
              externalPayoutId: payoutReference,
              createdByUser: { connect: { userId: requestUser.id } },
            });
          }
        });
      } catch (error) {
        // Money already left NotchPay at this point — make the gap
        // findable for manual reconciliation instead of a bare 500.
        this.logger.error(
          `Payout ${payoutReference} of ${send} XAF (withdrawal ${amount} XAF, cash-out fee ${cashoutFee} XAF, transfer fee ${payoutFee} XAF) for parish ${
            parish.parishId
          } was SENT but NOT recorded in the ledger: ${error?.message ?? error}`
        );
        throw error;
      }

      return {
        code: 201,
        message: 'Payment initiated successfully',
        amount,
        sent: send,
        cashoutFee,
      };
    }

    // NotchPay's own reason (validation errors, balance, limits…) is the
    // only way to tell why a payout was refused — log the full response
    // and pass its message along, instead of a bare "not accepted".
    this.logger.warn(
      `NotchPay transfer not accepted for parish ${
        parish.parishId
      }: ${JSON.stringify(withdrawalData)}`
    );
    throw new UnprocessableEntityException('withdrawalNotAccepted', {
      cause: new Error(),
      description: `Withdrawal was not accepted by the payment provider${
        withdrawalData.message ? `: ${withdrawalData.message}` : '.'
      }`,
    });
  }

  async createOrRetreiveRecipient(
    parishId: string,
    payoutNumber: string
  ): Promise<string> {
    const referenceId = createId();

    const parish = await this.prismaService.parish.findUnique({
      where: { parishId },
      include: { user: { select: { email: true } } },
    });

    if (parish?.receiverId) {
      return parish.receiverId;
    }

    const { channel, localNumber } = mobileMoneyChannel(payoutNumber);

    const optionCreateRecipient = {
      method: 'POST',
      headers: notchPayHeaders({ granted: true }),
      body: JSON.stringify({
        channel,
        // Both are the payout number: NotchPay checks the recipient's
        // `phone` when paying out, so the parish's contact phone here would
        // send the money to the wrong number.
        account_number: `+237${localNumber}`,
        phone: `+237${localNumber}`,
        email: parish?.user.email,
        country: 'CM',
        name: parish?.name,
        description: 'Cash out parish money',
        reference: referenceId,
      }),
    };

    // Same split as withdrawMoney: only the network call is caught here, so
    // the "creation rejected" business exception below propagates as-is
    // instead of being re-caught and re-wrapped by this same try.
    let createRecipient: { code?: number | string; recipient?: { id?: string } };
    try {
      createRecipient = await fetch(
        'https://api.notchpay.co/recipients',
        optionCreateRecipient
      ).then((response) => response.json());
    } catch (error) {
      this.logger.error(
        `NotchPay unreachable creating recipient for parish ${parishId}: ${
          error?.message ?? error
        }`
      );
      throw new UnprocessableEntityException('withdrawalRecipientFailed', {
        cause: error instanceof Error ? error : new Error(String(error)),
        description: 'Could not reach the payment provider.',
      });
    }

    // NotchPay's own recipient id (e.g. "rcp_…") — what a transfer's
    // `recipient` field must name. Not our `referenceId`, which is only
    // the merchant reference we tagged the recipient with.
    const notchRecipientId = createRecipient.recipient?.id;
    if (
      [200, 201].includes(Number(createRecipient.code)) &&
      notchRecipientId
    ) {
      // Internal update — this is a system-derived cache of the NotchPay
      // recipient id, not a user-initiated edit, so no requestUser/
      // ownership check applies here.
      await this.parishService.update(parishId, {
        receiverId: notchRecipientId,
      });
      this.logger.log(
        `NotchPay recipient ${notchRecipientId} created for parish ${parishId} (${channel})`
      );
      return notchRecipientId;
    }

    this.logger.warn(
      `NotchPay refused recipient for parish ${parishId}: ${JSON.stringify(
        createRecipient
      )}`
    );

    throw new UnprocessableEntityException('withdrawalRecipientFailed', {
      cause: new Error(),
      description: 'Failed to create payout recipient.',
    });
  }

  /**
   * Admin-only. NotchPay has no refund API (verified against their public
   * docs), so this doesn't call out to them — it assumes the money was
   * already returned to the believer outside the platform (manually, or via
   * NotchPay support) and reverses our internal ledger to match: marks the
   * Payment REFUNDED and writes one INCOME_REVERSAL per original split row.
   */
  async refundPayment(paymentId: string, requestUser: { id: string }) {
    const payment = await this.prismaService.payment.findUnique({
      where: { paymentId },
      include: { transactions: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status === 'REFUNDED') {
      throw new BadRequestException('Payment already refunded');
    }

    const reversibleRows = payment.transactions.filter((t) =>
      ['INCOME', 'PLATFORM_FEE'].includes(t.transactionType)
    );

    // Serializable (see PrismaService.runSerializableTransaction) so a
    // refund racing with a concurrent payment/withdrawal for the same
    // owner can't produce a lost update. Starting balances are cached
    // per (ownerId, ownerType) as they're encountered, instead of one
    // query per reversed row — the same pattern notifyPayment uses,
    // reintroduced here after a review found this loop had regressed to
    // the per-row query it was meant to avoid.
    const result = await this.prismaService.runSerializableTransaction(
      async (tx) => {
        const balanceCache = new Map<string, number>();

        for (const row of reversibleRows) {
          const cacheKey = `${row.ownerType}:${row.ownerId}`;
          const previousBalance =
            balanceCache.get(cacheKey) ??
            (await this.transactionsService.getCurrentBalance(
              tx,
              row.ownerId,
              row.ownerType
            ));

          const { balanceAfter } =
            await this.transactionsService.createAtBalance(
              tx,
              {
                transactionType: 'INCOME_REVERSAL',
                ownerId: row.ownerId,
                ownerType: row.ownerType,
                amount: -row.amount,
                payment: { connect: { paymentId } },
                createdByUser: { connect: { userId: requestUser.id } },
                note: `Reversal of ${row.transactionType} ${row.transactionId}`,
              },
              previousBalance
            );
          balanceCache.set(cacheKey, balanceAfter);
        }

        await tx.payment.update({
          where: { paymentId },
          data: { status: 'REFUNDED' },
        });
        await this.recordPaymentAudits(
          tx,
          [paymentId],
          PaymentStatus.REFUNDED,
          PaymentAudiAction.UPDATED,
          requestUser.id
        );

        return { code: 200, message: 'Payment refunded and ledger reversed.' };
      }
    );

    this.logger.log(
      `Payment ${paymentId} (${payment.referenceId}) REFUNDED by user ${requestUser.id}`
    );
    return result;
  }
}
