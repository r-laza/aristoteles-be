-- Reconcile payment columns on databases whose recorded migration history has
-- drifted from the physical schema. Existing payment rows remain unchanged.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'YAPE';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PLIN';

ALTER TABLE "Payment"
ADD COLUMN IF NOT EXISTS "paymentType" "PaymentType" NOT NULL DEFAULT 'ENROLLMENT',
ADD COLUMN IF NOT EXISTS "period" TEXT,
ADD COLUMN IF NOT EXISTS "payerName" TEXT,
ADD COLUMN IF NOT EXISTS "payerDocumentType" "ReceiptDocumentType",
ADD COLUMN IF NOT EXISTS "payerDocumentNumber" TEXT,
ADD COLUMN IF NOT EXISTS "payerRelationship" "ReceiptRelationship",
ADD COLUMN IF NOT EXISTS "payerRelationshipOther" TEXT,
ADD COLUMN IF NOT EXISTS "receiptNumber" TEXT,
ADD COLUMN IF NOT EXISTS "receiptGeneratedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "paymentEvidenceKey" TEXT,
ADD COLUMN IF NOT EXISTS "paymentEvidenceOriginalName" TEXT,
ADD COLUMN IF NOT EXISTS "paymentEvidenceMimeType" TEXT,
ADD COLUMN IF NOT EXISTS "paymentEvidenceStorage" TEXT,
ADD COLUMN IF NOT EXISTS "collectorId" INTEGER,
ADD COLUMN IF NOT EXISTS "registeredBranchId" INTEGER,
ADD COLUMN IF NOT EXISTS "branchName" TEXT,
ADD COLUMN IF NOT EXISTS "groupName" TEXT;

CREATE TABLE IF NOT EXISTS "ReceiptCounter" (
  "year" INTEGER NOT NULL,
  "lastValue" INTEGER NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReceiptCounter_pkey" PRIMARY KEY ("year")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Payment_receiptNumber_key"
ON "Payment"("receiptNumber");

CREATE INDEX IF NOT EXISTS "Payment_collectorId_paymentDate_idx"
ON "Payment"("collectorId", "paymentDate");

CREATE INDEX IF NOT EXISTS "Payment_registeredBranchId_paymentDate_idx"
ON "Payment"("registeredBranchId", "paymentDate");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Payment_collectorId_fkey'
      AND conrelid = '"Payment"'::regclass
  ) THEN
    ALTER TABLE "Payment"
    ADD CONSTRAINT "Payment_collectorId_fkey"
    FOREIGN KEY ("collectorId") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
