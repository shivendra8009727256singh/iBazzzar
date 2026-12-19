-- Co-owners of a store, handing a store or business account to a new owner, and a waiting time before payouts after the
-- owner or the bank account changes. Additive. Code from before this treats a co-owner as the role they also hold.
ALTER TABLE "seller_members" ADD COLUMN "coOwner" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_co_owner" CHECK (NOT "coOwner" OR "role" = 'STAFF');

-- No payout before this moment (apart from a hold placed by IBazzzar's finance team).
ALTER TABLE "seller_stores" ADD COLUMN "payoutHoldUntil" TIMESTAMPTZ(3);

CREATE TYPE "TransferStatus" AS ENUM ('CODE_SENT', 'WAITING', 'COMPLETED', 'DECLINED', 'CANCELLED');
CREATE TABLE "ownership_transfers" (
    "id" UUID NOT NULL,
    "storeId" UUID,
    "organizationId" UUID,
    "fromUserId" UUID NOT NULL,
    "toUserId" UUID NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'CODE_SENT',
    "codeHash" TEXT,
    "codeAttempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ownership_transfers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ownership_transfers_one_team" CHECK (("storeId" IS NULL) <> ("organizationId" IS NULL)),
    CONSTRAINT "ownership_transfers_people" CHECK ("fromUserId" <> "toUserId"),
    CONSTRAINT "ownership_transfers_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "seller_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ownership_transfers_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ownership_transfers_storeId_status_idx" ON "ownership_transfers"("storeId", "status");
CREATE INDEX "ownership_transfers_organizationId_status_idx" ON "ownership_transfers"("organizationId", "status");
CREATE INDEX "ownership_transfers_toUserId_status_idx" ON "ownership_transfers"("toUserId", "status");
