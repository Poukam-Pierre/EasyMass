-- The platform pays the parish's mobile-money cash-out fee: a withdrawal
-- sends the requested amount plus the operator's fee, so the parish keeps
-- the full amount after cashing out (pricing spec, section 3).

-- CreateEnum
CREATE TYPE "MobileOperator" AS ENUM ('mtn', 'orange');

-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'cashout_fee';

-- AlterTable
-- Smallest amount a parish may withdraw at once (small cash-outs cost a
-- flat 54 XAF fee, so they are batched instead).
ALTER TABLE "pricing_settings" ADD COLUMN     "minWithdrawal" DOUBLE PRECISION NOT NULL DEFAULT 10000;

-- CreateTable
CREATE TABLE "cashout_fee_grid" (
    "operator" "MobileOperator" NOT NULL,
    "bands" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByUserId" TEXT,

    CONSTRAINT "cashout_fee_grid_pkey" PRIMARY KEY ("operator")
);

-- CreateIndex
CREATE INDEX "fk_CashoutFeeGrid_User_idx" ON "cashout_fee_grid"("updatedByUserId");

-- AddForeignKey
ALTER TABLE "cashout_fee_grid" ADD CONSTRAINT "fk_CashoutFeeGrid_User" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("userId") ON DELETE SET NULL ON UPDATE CASCADE;

-- Customer cash-out grids published by MTN Mobile Money and Orange Money
-- Cameroon, consulted 13 Dec 2026. Fee = pct% of the amount + fixed,
-- rounded up to the franc. Editable afterwards on the admin pricing page.
INSERT INTO "cashout_fee_grid" ("operator", "bands", "updatedAt") VALUES
('mtn', '[{"from":100,"to":4166,"pct":0,"fixed":54},{"from":4167,"to":333332,"pct":1.2,"fixed":4},{"from":333333,"to":500000,"pct":0,"fixed":4004}]', CURRENT_TIMESTAMP),
('orange', '[{"from":50,"to":4999,"pct":0,"fixed":54},{"from":5000,"to":399999,"pct":1,"fixed":4},{"from":400000,"to":500000,"pct":0,"fixed":4004}]', CURRENT_TIMESTAMP);
