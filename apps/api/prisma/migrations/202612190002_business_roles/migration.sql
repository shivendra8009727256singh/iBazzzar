-- Business accounts: two more roles (Admin runs the team and settings; Finance sees orders, dues and spending) and an
-- optional spending limit per member. Additive. NULL means no limit; the owner never has one.
-- The new role values must not be given to anyone until the code that knows them is live.
ALTER TYPE "OrgRole" ADD VALUE IF NOT EXISTS 'ADMIN';
ALTER TYPE "OrgRole" ADD VALUE IF NOT EXISTS 'FINANCE';

ALTER TABLE "organization_members" ADD COLUMN "orderLimitPaise" DECIMAL(14,0);
ALTER TABLE "organization_members" ADD COLUMN "monthlyLimitPaise" DECIMAL(14,0);
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_limits" CHECK (
  ("orderLimitPaise" IS NULL OR "orderLimitPaise" >= 0) AND ("monthlyLimitPaise" IS NULL OR "monthlyLimitPaise" >= 0)
  AND ("role" <> 'OWNER' OR ("orderLimitPaise" IS NULL AND "monthlyLimitPaise" IS NULL)));

-- Limits chosen while inviting apply from the moment the person joins.
ALTER TABLE "team_invitations" ADD COLUMN "orderLimitPaise" DECIMAL(14,0);
ALTER TABLE "team_invitations" ADD COLUMN "monthlyLimitPaise" DECIMAL(14,0);
