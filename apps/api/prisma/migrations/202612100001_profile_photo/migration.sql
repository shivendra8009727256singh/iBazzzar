-- Profile photo: optional, for every account (shoppers, business buyers, sellers, staff).
ALTER TYPE "MediaOwner" ADD VALUE IF NOT EXISTS 'AVATAR';
ALTER TABLE "users" ADD COLUMN "avatarUrl" TEXT;
