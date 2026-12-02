CREATE TYPE "AcademicCycleType" AS ENUM ('ANNUAL', 'SUMMER');
CREATE TYPE "CyclePaymentType" AS ENUM ('MONTHLY', 'INSTALLMENTS');

ALTER TABLE "AcademicCycle"
ADD COLUMN "cycleType" "AcademicCycleType" NOT NULL DEFAULT 'ANNUAL',
ADD COLUMN "paymentType" "CyclePaymentType" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN "installmentCount" INTEGER;

ALTER TABLE "AcademicCycle"
ADD CONSTRAINT "AcademicCycle_payment_configuration_check"
CHECK (
  ("cycleType" = 'ANNUAL' AND "paymentType" = 'MONTHLY' AND "installmentCount" IS NULL)
  OR
  ("cycleType" = 'SUMMER' AND "paymentType" = 'INSTALLMENTS' AND "installmentCount" BETWEEN 1 AND 3)
);
