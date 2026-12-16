import { IsNumber, IsOptional, Min } from 'class-validator';

/** Any subset of the checkout pricing rules; omitted fields keep their
 * value. Cross-field rules (a buyer price within its ceiling) are checked
 * by PricingService with validatePricingConfig. */
export class UpdatePricingSettingsDto {
  @IsOptional() @IsNumber() @Min(0) localFeePct?: number;
  @IsOptional() @IsNumber() @Min(0) localMinFee?: number;
  @IsOptional() @IsNumber() @Min(0) localMinFeeBelow?: number;
  @IsOptional() @IsNumber() @Min(0) intlParishAmount?: number;
  @IsOptional() @IsNumber() @Min(0) intlPriceEur?: number;
  @IsOptional() @IsNumber() @Min(0) intlPriceUsd?: number;
  @IsOptional() @IsNumber() @Min(0) intlCapEur?: number;
  @IsOptional() @IsNumber() @Min(0) intlCapUsd?: number;
  @IsOptional() @IsNumber() @Min(0) minWithdrawal?: number;
}
