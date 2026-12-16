import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsNumber, Min, ValidateNested } from 'class-validator';

class CashoutFeeBandDto {
  @IsNumber() @Min(0) from: number;
  @IsNumber() @Min(0) to: number;
  @IsNumber() @Min(0) pct: number;
  @IsNumber() @Min(0) fixed: number;
}

/** A whole grid for one operator, replacing the current one. Order and
 * contiguity are checked by PricingService with validateCashoutGrid. */
export class UpdateCashoutGridDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CashoutFeeBandDto)
  bands: CashoutFeeBandDto[];
}
