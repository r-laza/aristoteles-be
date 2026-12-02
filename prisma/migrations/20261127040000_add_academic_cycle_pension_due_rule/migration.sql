-- The payment configuration migration may already be applied, so add the
-- cycle-level due rule in a forward-only migration. Existing cycles remain
-- valid with NULL and receive no financial or classification changes.
ALTER TABLE "AcademicCycle"
ADD COLUMN "pensionDueRule" "PreuniversityDueRule";

-- Installment count is selected per enrollment, not per Summer cycle. Keep
-- the legacy column and its data for compatibility, but stop requiring it.
ALTER TABLE "AcademicCycle"
DROP CONSTRAINT "AcademicCycle_payment_configuration_check";

ALTER TABLE "AcademicCycle"
ADD CONSTRAINT "AcademicCycle_payment_configuration_check"
CHECK (
  ("cycleType" = 'ANNUAL' AND "paymentType" = 'MONTHLY')
  OR
  ("cycleType" = 'SUMMER' AND "paymentType" = 'INSTALLMENTS')
);
