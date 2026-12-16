import { IsIn, IsOptional } from 'class-validator';
import { DateRangeQueryDto } from '../../common/dto/date-range-query.dto';

export const MASS_ORDER_PERIODS = ['upcoming', 'past'] as const;
export type MassOrderPeriod = (typeof MASS_ORDER_PERIODS)[number];

/** The parish's Mass Requests list. Unlike other date-range lists, `from`
 * and `to` here filter on the MASS date (when it is celebrated), not on
 * when the order was placed. */
export class MassOrderListQueryDto extends DateRangeQueryDto {
  /** upcoming (default): masses not started yet. past: already started. */
  @IsIn(MASS_ORDER_PERIODS)
  @IsOptional()
  period?: MassOrderPeriod;
}
