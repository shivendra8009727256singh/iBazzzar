-- IBazzzar's own store, run from the admin console: a flag on the store (only one), the purchase cost of each listing,
-- and that cost copied onto order lines for the profit report. Additive only.
ALTER TABLE "seller_stores" ADD COLUMN "platformStore" BOOLEAN;
CREATE UNIQUE INDEX "seller_stores_platformStore_key" ON "seller_stores"("platformStore");
ALTER TABLE "seller_listings" ADD COLUMN "costPaise" DECIMAL(14,0);
ALTER TABLE "order_items" ADD COLUMN "unitCostPaise" DECIMAL(14,0);
