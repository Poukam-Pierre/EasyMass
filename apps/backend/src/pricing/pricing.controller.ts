import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Put,
  Request,
} from '@nestjs/common';
import { MobileOperator, UserRole } from '@prisma/client';
import { Public } from '../auth/decorator/public.decorator';
import { Roles } from '../auth/decorator/roles.decorator';
import { AuthenticatedRequest } from '../common/authenticated-request';
import { UpdateCashoutGridDto } from './dto/update-cashout-grid.dto';
import { UpdatePricingSettingsDto } from './dto/update-pricing-settings.dto';
import { PricingService } from './pricing.service';

@Controller('pricing')
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  /** What a believer may see before checkout: the fixed international
   * prices and the local fee rule. */
  @Public()
  @Get('public')
  async findPublic() {
    const cfg = await this.pricingService.getConfig();
    return {
      intlPrices: { EUR: cfg.intlPriceEur, USD: cfg.intlPriceUsd },
      intlParishAmount: cfg.intlParishAmount,
      localFeePct: cfg.localFeePct,
      localMinFee: cfg.localMinFee,
      localMinFeeBelow: cfg.localMinFeeBelow,
    };
  }

  @Get()
  @Roles(UserRole.ADMIN)
  findSettings() {
    return this.pricingService.getSettings();
  }

  @Patch()
  @Roles(UserRole.ADMIN)
  update(
    @Body() dto: UpdatePricingSettingsDto,
    @Request() request: AuthenticatedRequest
  ) {
    return this.pricingService.update(dto, request.user.id);
  }

  @Get('cashout-grids')
  @Roles(UserRole.ADMIN)
  findCashoutGrids() {
    return this.pricingService.getCashoutGrids();
  }

  /** Replaces one operator's whole grid (MTN or ORANGE). */
  @Put('cashout-grids/:operator')
  @Roles(UserRole.ADMIN)
  updateCashoutGrid(
    @Param('operator') operator: string,
    @Body() dto: UpdateCashoutGridDto,
    @Request() request: AuthenticatedRequest
  ) {
    const key = operator.toUpperCase();
    if (!(key in MobileOperator)) {
      throw new BadRequestException(`Unknown operator ${operator}.`);
    }
    return this.pricingService.updateCashoutGrid(
      key as MobileOperator,
      dto,
      request.user.id
    );
  }
}
