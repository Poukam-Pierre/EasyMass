-- Sleep mode: priests and administrators are put to sleep instead of being
-- deleted, so masses and parishes that point at them keep their history.
-- (Parishes need no column: sleep mode is isBlocked + payoutBlocked.)

-- AlterTable
ALTER TABLE "priest" ADD COLUMN     "sleepingAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "administrator" ADD COLUMN     "sleepingAt" TIMESTAMP(3);
