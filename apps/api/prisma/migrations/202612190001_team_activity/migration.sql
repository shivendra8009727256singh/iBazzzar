-- The team activity log: audit entries made while working in a store or a business account carry that team's id, so its
-- owner can read them. Entries by IBazzzar's own staff carry neither. Additive: older code ignores the columns.
ALTER TABLE "audit_logs" ADD COLUMN "storeId" UUID;
ALTER TABLE "audit_logs" ADD COLUMN "organizationId" UUID;

-- Earlier entries: only those made by someone who is on the team now and isn't IBazzzar staff (a staff member's action on
-- a store must never show up as the team's own).
UPDATE "audit_logs" a SET "storeId" = m."storeId"
FROM "seller_members" m
WHERE a."actorId" = m."userId"::text
  AND NOT EXISTS (SELECT 1 FROM "user_roles" r WHERE r."userId" = m."userId")
  AND ((a."entityType" = 'store' AND a."entityId" = m."storeId"::text)
    OR (a."entityType" = 'seller_order' AND EXISTS (SELECT 1 FROM "seller_orders" x WHERE x.id::text = a."entityId" AND x."storeId" = m."storeId"))
    OR (a."entityType" = 'listing' AND EXISTS (SELECT 1 FROM "seller_listings" x WHERE x.id::text = a."entityId" AND x."storeId" = m."storeId"))
    OR (a."entityType" = 'promotion' AND a.action LIKE 'deal.%' AND EXISTS (SELECT 1 FROM "promotions" x WHERE x.id::text = a."entityId" AND x."storeId" = m."storeId"))
    OR (a."entityType" = 'catalog_product' AND EXISTS (SELECT 1 FROM "catalog_products" x WHERE x.id::text = a."entityId" AND x."createdByStoreId" = m."storeId")));

UPDATE "audit_logs" a SET "organizationId" = m."organizationId"
FROM "organization_members" m
WHERE a."actorId" = m."userId"::text
  AND NOT EXISTS (SELECT 1 FROM "user_roles" r WHERE r."userId" = m."userId")
  AND ((a."entityType" = 'organization' AND a."entityId" = m."organizationId"::text)
    OR (a."entityType" = 'rfq' AND EXISTS (SELECT 1 FROM "rfqs" x WHERE x.id::text = a."entityId" AND x."organizationId" = m."organizationId"))
    OR (a."entityType" = 'purchase_order' AND a.action <> 'purchase-order.seller-confirmed' AND EXISTS (SELECT 1 FROM "purchase_orders" x WHERE x.id::text = a."entityId" AND x."organizationId" = m."organizationId")));

CREATE INDEX "audit_logs_storeId_createdAt_idx" ON "audit_logs"("storeId", "createdAt");
CREATE INDEX "audit_logs_organizationId_createdAt_idx" ON "audit_logs"("organizationId", "createdAt");
