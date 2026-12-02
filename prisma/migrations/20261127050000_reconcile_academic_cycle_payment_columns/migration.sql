-- Reconcile databases whose migration history was recorded against a
-- different connection or whose AcademicCycle payment columns are incomplete.
-- Every operation is data-preserving and safe when the column already exists.
ALTER TABLE "AcademicCycle"
ADD COLUMN IF NOT EXISTS "cycleType" "AcademicCycleType" NOT NULL DEFAULT 'ANNUAL',
ADD COLUMN IF NOT EXISTS "paymentType" "CyclePaymentType" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN IF NOT EXISTS "installmentCount" INTEGER,
ADD COLUMN IF NOT EXISTS "pensionDueRule" "PreuniversityDueRule";

-- The installment count belongs to each Summer enrollment. Retain the legacy
-- cycle column and any existing values, but do not require it for new cycles.
ALTER TABLE "AcademicCycle"
DROP CONSTRAINT IF EXISTS "AcademicCycle_payment_configuration_check";

ALTER TABLE "AcademicCycle"
ADD CONSTRAINT "AcademicCycle_payment_configuration_check"
CHECK (
  ("cycleType" = 'ANNUAL' AND "paymentType" = 'MONTHLY')
  OR
  ("cycleType" = 'SUMMER' AND "paymentType" = 'INSTALLMENTS')
);
