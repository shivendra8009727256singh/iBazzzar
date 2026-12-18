-- Store team roles. Every store gets five built-in roles; owners can adjust them and add their own.
-- Existing staff become Managers: until now staff could do everything except settings, bank, payouts and the team,
-- which is what a Manager can do (plus the store profile, which owners can switch off for the role).

CREATE TABLE "store_roles" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "key" TEXT,
  "name" TEXT NOT NULL,
  "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updatedBy" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "store_roles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "store_roles_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "seller_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "store_roles_key_check" CHECK ("key" IS NULL OR "key" IN ('MANAGER', 'CATALOGUE', 'ORDERS', 'ACCOUNTS', 'SUPPORT')),
  CONSTRAINT "store_roles_name_check" CHECK (length(btrim("name")) BETWEEN 2 AND 40)
);
CREATE UNIQUE INDEX "store_roles_storeId_key_key" ON "store_roles"("storeId", "key");
CREATE INDEX "store_roles_storeId_idx" ON "store_roles"("storeId");
-- Two roles in one store can't share a name (ignoring case and spaces at the ends).
CREATE UNIQUE INDEX "store_roles_storeId_name_key" ON "store_roles"("storeId", lower(btrim("name")));

ALTER TABLE "seller_members" ADD COLUMN "storeRoleId" UUID;
CREATE INDEX "seller_members_storeRoleId_idx" ON "seller_members"("storeRoleId");

-- The built-in roles for every existing store (same defaults as storeRoleDefaults in packages/shared).
INSERT INTO "store_roles" ("id", "storeId", "key", "name", "permissions", "updatedAt")
SELECT gen_random_uuid(), s.id, r.key, r.name, r.permissions, CURRENT_TIMESTAMP
FROM "seller_stores" s
CROSS JOIN (VALUES
  ('MANAGER', 'Manager', ARRAY['products.view', 'products.manage', 'stock.manage', 'deals.manage', 'orders.view', 'orders.fulfil', 'orders.cancel', 'returns.manage', 'b2b.view', 'b2b.manage', 'reviews.view', 'finance.view', 'settings.manage']),
  ('CATALOGUE', 'Catalogue', ARRAY['products.view', 'products.manage', 'stock.manage', 'deals.manage', 'reviews.view']),
  ('ORDERS', 'Orders & packing', ARRAY['products.view', 'orders.view', 'orders.fulfil', 'orders.cancel', 'returns.manage']),
  ('ACCOUNTS', 'Accounts', ARRAY['orders.view', 'b2b.view', 'finance.view']),
  ('SUPPORT', 'Support', ARRAY['products.view', 'orders.view', 'b2b.view', 'b2b.manage', 'reviews.view'])
) AS r(key, name, permissions);

UPDATE "seller_members" m SET "storeRoleId" = r.id
FROM "store_roles" r
WHERE m.role = 'STAFF' AND r."storeId" = m."storeId" AND r.key = 'MANAGER';

-- The owner has every power through ownership; everyone else works through a role of the same store.
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_role_check"
  CHECK ((role = 'OWNER' AND "storeRoleId" IS NULL) OR (role = 'STAFF' AND "storeRoleId" IS NOT NULL));

-- A member's role must belong to the same store (the foreign key covers both columns).
CREATE UNIQUE INDEX "store_roles_id_storeId_key" ON "store_roles"("id", "storeId");
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_storeRoleId_storeId_fkey"
  FOREIGN KEY ("storeRoleId", "storeId") REFERENCES "store_roles"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every new store gets the built-in roles the moment it is created, however it is created (sign-up, the own-store
-- setup, data scripts). Same defaults as above and as storeRoleDefaults in packages/shared.
CREATE FUNCTION "create_store_roles"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "store_roles" ("id", "storeId", "key", "name", "permissions", "updatedAt")
  SELECT gen_random_uuid(), NEW.id, r.key, r.name, r.permissions, CURRENT_TIMESTAMP
  FROM (VALUES
    ('MANAGER', 'Manager', ARRAY['products.view', 'products.manage', 'stock.manage', 'deals.manage', 'orders.view', 'orders.fulfil', 'orders.cancel', 'returns.manage', 'b2b.view', 'b2b.manage', 'reviews.view', 'finance.view', 'settings.manage']),
    ('CATALOGUE', 'Catalogue', ARRAY['products.view', 'products.manage', 'stock.manage', 'deals.manage', 'reviews.view']),
    ('ORDERS', 'Orders & packing', ARRAY['products.view', 'orders.view', 'orders.fulfil', 'orders.cancel', 'returns.manage']),
    ('ACCOUNTS', 'Accounts', ARRAY['orders.view', 'b2b.view', 'finance.view']),
    ('SUPPORT', 'Support', ARRAY['products.view', 'orders.view', 'b2b.view', 'b2b.manage', 'reviews.view'])
  ) AS r(key, name, permissions)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER "seller_stores_create_roles" AFTER INSERT ON "seller_stores" FOR EACH ROW EXECUTE FUNCTION "create_store_roles"();

-- Code from before roles adds staff without a role. Give them the store's Manager role (what "staff" meant then), so
-- the database can be upgraded before the new code is deployed without breaking invitations.
CREATE FUNCTION "default_staff_role"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'STAFF' AND NEW."storeRoleId" IS NULL THEN
    SELECT id INTO NEW."storeRoleId" FROM "store_roles" WHERE "storeId" = NEW."storeId" AND key = 'MANAGER';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seller_members_default_role" BEFORE INSERT ON "seller_members" FOR EACH ROW EXECUTE FUNCTION "default_staff_role"();
