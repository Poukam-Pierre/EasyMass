import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { MobileOperator, Prisma, PricingSettings } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateCashoutGridDto } from './dto/update-cashout-grid.dto';
import { UpdatePricingSettingsDto } from './dto/update-pricing-settings.dto';
import {
  CashoutFeeBand,
  DEFAULT_CASHOUT_GRIDS,
  DEFAULT_PRICING_CONFIG,
  INTL_CURRENCIES,
  PricingConfig,
  maxCashoutRequest,
  orderEconomics,
  validateCashoutGrid,
  validatePricingConfig,
} from './pricing-engine';

/** Local parish prices checked for a negative margin after a change. */
const MARGIN_CHECK_LOCAL_PRICES = [500, 1000, 1999, 2000, 3000, 5000];

/**
 * Loads the admin-editable checkout rules (PricingSettings, one row) and
 * merges them over the spec's defaults into the PricingConfig the pure
 * engine takes. The economics-only parameters (provider fees, rates,
 * simulation targets) are not stored yet and keep their spec defaults.
 */
@Injectable()
export class PricingService implements OnModuleInit {
  private readonly logger = new Logger(PricingService.name);

  constructor(private readonly prismaService: PrismaService) {}

  /** The spec asks the app to refuse to start with a buyer price above
   * its ceiling. Updates are validated too, so this only trips on a row
   * edited directly in the database. */
  async onModuleInit() {
    const problems = validatePricingConfig(await this.getConfig());
    if (problems.length > 0) {
      throw new Error(`Invalid pricing settings: ${problems.join('; ')}`);
    }
  }

  /** The settings row, created with the spec's defaults if missing (the
   * migration inserts it; this covers a database built another way).
   * A plain read otherwise: this runs on every checkout and withdrawal
   * quote, and must neither write nor lock the row. */
  async getSettings(): Promise<PricingSettings> {
    const row = await this.prismaService.pricingSettings.findUnique({
      where: { id: 1 },
    });
    // upsert (not create) only when missing, so two first reads at the
    // same time can't both try to insert it.
    return (
      row ??
      this.prismaService.pricingSettings.upsert({
        where: { id: 1 },
        create: { id: 1 },
        update: {},
      })
    );
  }

  async getConfig(): Promise<PricingConfig> {
    return toConfig(await this.getSettings());
  }

  async update(dto: UpdatePricingSettingsDto, updatedByUserId: string) {
    const current = await this.getSettings();
    const next = toConfig({ ...current, ...dto });
    const problems = validatePricingConfig(next);
    if (problems.length > 0) {
      throw new BadRequestException('invalidPricingSettings', {
        cause: new Error(),
        description: problems.join('; '),
      });
    }
    const saved = await this.prismaService.pricingSettings.update({
      where: { id: 1 },
      data: { ...dto, updatedByUserId },
    });
    this.warnOnNegativeMargins(next);
    return saved;
  }

  /** One operator's cash-out fee grid, created from the published
   * defaults if missing (the migration inserts both). */
  async getCashoutGrid(operator: MobileOperator): Promise<CashoutFeeBand[]> {
    return (await this.getCashoutGridRow(operator)).bands as unknown as CashoutFeeBand[];
  }

  /** Both grids, with the largest amount a parish can ask for in one
   * cash-out on each, for the admin pricing page. */
  async getCashoutGrids() {
    return Promise.all(
      Object.values(MobileOperator).map(async (operator) => {
        const row = await this.getCashoutGridRow(operator);
        const bands = row.bands as unknown as CashoutFeeBand[];
        return {
          operator,
          bands,
          maxRequest: maxCashoutRequest(bands),
          updatedAt: row.updatedAt,
        };
      })
    );
  }

  /** Like getSettings: a plain read, creating the default grid only if
   * the row is missing. */
  private async getCashoutGridRow(operator: MobileOperator) {
    const row = await this.prismaService.cashoutFeeGrid.findUnique({
      where: { operator },
    });
    return (
      row ??
      this.prismaService.cashoutFeeGrid.upsert({
        where: { operator },
        create: {
          operator,
          bands: DEFAULT_CASHOUT_GRIDS[operator] as unknown as Prisma.InputJsonValue,
        },
        update: {},
      })
    );
  }

  async updateCashoutGrid(
    operator: MobileOperator,
    dto: UpdateCashoutGridDto,
    updatedByUserId: string
  ) {
    const bands: CashoutFeeBand[] = dto.bands.map(({ from, to, pct, fixed }) => ({
      from,
      to,
      pct,
      fixed,
    }));
    const problems = validateCashoutGrid(bands);
    if (problems.length > 0) {
      throw new BadRequestException('invalidCashoutGrid', {
        cause: new Error(),
        description: problems.join(' '),
      });
    }
    const json = bands as unknown as Prisma.InputJsonValue;
    await this.prismaService.cashoutFeeGrid.upsert({
      where: { operator },
      create: { operator, bands: json, updatedByUserId },
      update: { bands: json, updatedByUserId },
    });
    return { operator, bands, maxRequest: maxCashoutRequest(bands) };
  }

  /** Logs a warning for every order type that now loses money (spec,
   * rules and edge cases), with the estimated provider fees. */
  private warnOnNegativeMargins(cfg: PricingConfig) {
    const orders = [
      ...MARGIN_CHECK_LOCAL_PRICES.map(
        (parishPrice) => ({ type: 'local', parishPrice }) as const
      ),
      ...INTL_CURRENCIES.map((currency) => ({ type: 'intl', currency }) as const),
    ];
    for (const order of orders) {
      const { margin } = orderEconomics(order, cfg);
      if (margin < 0) {
        const label =
          order.type === 'local'
            ? `local order at ${order.parishPrice} XAF`
            : `international order in ${order.currency}`;
        this.logger.warn(
          `Pricing settings leave a negative margin on a ${label}: ${margin.toFixed(2)} XAF`
        );
      }
    }
  }
}

function toConfig(
  settings: Omit<PricingSettings, 'id' | 'updatedAt' | 'updatedByUserId'>
): PricingConfig {
  return {
    ...DEFAULT_PRICING_CONFIG,
    localFeePct: settings.localFeePct,
    localMinFee: settings.localMinFee,
    localMinFeeBelow: settings.localMinFeeBelow,
    intlParishAmount: settings.intlParishAmount,
    intlPriceEur: settings.intlPriceEur,
    intlPriceUsd: settings.intlPriceUsd,
    intlCapEur: settings.intlCapEur,
    intlCapUsd: settings.intlCapUsd,
    minWithdrawal: settings.minWithdrawal,
  };
}
