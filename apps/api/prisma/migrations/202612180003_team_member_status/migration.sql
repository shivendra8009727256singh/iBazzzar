-- Team members (store staff and business buyers/approvers) can be paused by the owner: they keep their account and their
-- place on the team, but can't open the team until resumed. lastActiveAt is when they last worked in that team.
-- Additive only: code from before this ignores the new columns.
ALTER TABLE "seller_members" ADD COLUMN "pausedAt" TIMESTAMPTZ(3);
ALTER TABLE "seller_members" ADD COLUMN "pausedBy" UUID;
ALTER TABLE "seller_members" ADD COLUMN "lastActiveAt" TIMESTAMPTZ(3);
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_owner_not_paused" CHECK ("role" <> 'OWNER' OR "pausedAt" IS NULL);

ALTER TABLE "organization_members" ADD COLUMN "pausedAt" TIMESTAMPTZ(3);
ALTER TABLE "organization_members" ADD COLUMN "pausedBy" UUID;
ALTER TABLE "organization_members" ADD COLUMN "lastActiveAt" TIMESTAMPTZ(3);
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_owner_not_paused" CHECK ("role" <> 'OWNER' OR "pausedAt" IS NULL);
