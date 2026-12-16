-- Pricing rules from the "EasyMess pricing & simulation spec" (Dec 2026):
-- local orders pay the parish price + a % fee (with a minimum below a
-- price threshold); international orders pay a fixed EUR/USD price and the
-- parish receives a fixed XAF amount.

-- AlterTable
-- What the parish is owed for each order, captured at checkout. Existing
-- orders stay NULL and keep being settled at Mass.price, as before.
ALTER TABLE "mass_order" ADD COLUMN     "parishAmount" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "pricing_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "localFeePct" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "localMinFee" DOUBLE PRECISION NOT NULL DEFAULT 150,
    "localMinFeeBelow" DOUBLE PRECISION NOT NULL DEFAULT 2000,
    "intlParishAmount" DOUBLE PRECISION NOT NULL DEFAULT 5000,
    "intlPriceEur" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "intlPriceUsd" DOUBLE PRECISION NOT NULL DEFAULT 17,
    "intlCapEur" DOUBLE PRECISION NOT NULL DEFAULT 18,
    "intlCapUsd" DOUBLE PRECISION NOT NULL DEFAULT 20,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByUserId" TEXT,

    CONSTRAINT "pricing_settings_pkey" PRIMARY KEY ("id"),
    -- A single row of settings, never a second set.
    CONSTRAINT "pricing_settings_single_row" CHECK ("id" = 1)
);

-- CreateIndex
CREATE INDEX "fk_PricingSettings_User_idx" ON "pricing_settings"("updatedByUserId");

-- AddForeignKey
ALTER TABLE "pricing_settings" ADD CONSTRAINT "fk_PricingSettings_User" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("userId") ON DELETE SET NULL ON UPDATE CASCADE;

-- The spec's defaults, in force from the moment this migration runs.
INSERT INTO "pricing_settings" ("id", "updatedAt") VALUES (1, CURRENT_TIMESTAMP);
