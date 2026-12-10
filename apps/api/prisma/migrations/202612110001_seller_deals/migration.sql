-- Seller-run flash deals and IBazzzar sale events with a shared discount. Additive: existing deals become events whose
-- discount the seller funds in full (as before), with coupons allowed (as before).
CREATE TYPE "PromotionKind" AS ENUM ('SELLER', 'EVENT');
CREATE TYPE "PromotionItemStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');

ALTER TABLE "promotions"
  ADD COLUMN "kind" "PromotionKind" NOT NULL DEFAULT 'EVENT',
  ADD COLUMN "storeId" UUID,
  ADD COLUMN "platformShareBps" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "budgetPaise" DECIMAL(14,0),
  ADD COLUMN "committedPaise" DECIMAL(14,0) NOT NULL DEFAULT 0,
  ADD COLUMN "allowCoupons" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "bannerUrl" TEXT,
  ADD COLUMN "stoppedAt" TIMESTAMPTZ(3),
  ADD COLUMN "stoppedBy" UUID,
  ADD COLUMN "stopReason" TEXT;
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "seller_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "promotions_storeId_endsAt_idx" ON "promotions"("storeId", "endsAt");
-- Money rules the database itself guarantees.
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_share_range" CHECK ("platformShareBps" BETWEEN 0 AND 10000);
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_seller_funds_own_deal" CHECK ("kind" <> 'SELLER' OR ("platformShareBps" = 0 AND "storeId" IS NOT NULL));
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_committed_within_budget" CHECK ("committedPaise" >= 0 AND ("budgetPaise" IS NULL OR "committedPaise" <= "budgetPaise"));

ALTER TABLE "promotion_items"
  ADD COLUMN "status" "PromotionItemStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "requestedBy" UUID,
  ADD COLUMN "decidedBy" UUID,
  ADD COLUMN "decidedAt" TIMESTAMPTZ(3),
  ADD COLUMN "note" TEXT,
  ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "order_items"
  ADD COLUMN "promotionId" UUID,
  ADD COLUMN "dealDiscountPaise" DECIMAL(14,0) NOT NULL DEFAULT 0,
  ADD COLUMN "dealSupportPaise" DECIMAL(14,0) NOT NULL DEFAULT 0;
CREATE INDEX "order_items_promotionId_idx" ON "order_items"("promotionId");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_deal_support_within_discount" CHECK ("dealSupportPaise" >= 0 AND "dealSupportPaise" <= "dealDiscountPaise");

CREATE TABLE "deal_reminders" (
  "userId" UUID NOT NULL,
  "promotionId" UUID NOT NULL,
  "notifiedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deal_reminders_pkey" PRIMARY KEY ("userId", "promotionId"),
  CONSTRAINT "deal_reminders_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "deal_reminders_promotionId_notifiedAt_idx" ON "deal_reminders"("promotionId", "notifiedAt");

CREATE TABLE "listing_price_history" (
  "id" BIGSERIAL NOT NULL,
  "listingId" UUID NOT NULL,
  "pricePaise" DECIMAL(14,0) NOT NULL,
  "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "listing_price_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "listing_price_history_listingId_changedAt_idx" ON "listing_price_history"("listingId", "changedAt");

-- Every price a listing takes is recorded, whichever code path changes it.
CREATE OR REPLACE FUNCTION record_listing_price() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW."pricePaise" IS DISTINCT FROM OLD."pricePaise" THEN
    INSERT INTO "listing_price_history" ("listingId", "pricePaise") VALUES (NEW."id", NEW."pricePaise");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "seller_listings_price_history" AFTER INSERT OR UPDATE OF "pricePaise" ON "seller_listings"
  FOR EACH ROW EXECUTE FUNCTION record_listing_price();
-- Today's prices are the starting point for listings that already exist.
INSERT INTO "listing_price_history" ("listingId", "pricePaise", "changedAt") SELECT "id", "pricePaise", "createdAt" FROM "seller_listings";
