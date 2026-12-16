import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';

export class WithdrawMoneyDto {
  // Whole francs; the minimum (PricingSettings.minWithdrawal) and the
  // largest single cash-out are checked by PaymentService.
  @IsInt()
  @Min(1)
  @IsNotEmpty()
  amount: number;

  // Re-checked server-side against the caller's own stored hash via
  // verifyCurrentPassword before the withdrawal proceeds — see
  // PaymentService.withdrawMoney.
  @IsString()
  @IsNotEmpty()
  password: string;
}

/** GET /payment/withdraw/quote?amount= */
export class WithdrawQuoteDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount: number;
}
