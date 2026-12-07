-- AlterTable
ALTER TABLE "offers" ADD COLUMN "canonical_key" TEXT,
ADD COLUMN "canonical_url" TEXT;

-- CreateIndex
CREATE INDEX "offers_merchantId_canonical_key_idx" ON "offers"("merchantId", "canonical_key");
