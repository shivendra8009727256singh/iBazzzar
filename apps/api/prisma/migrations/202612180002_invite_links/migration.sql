-- Team invitations carry a secret join link (/join/<token>). Only its sha256 is stored. Invitations sent before this
-- have no link and are still accepted from the invited person's account page.
ALTER TABLE "team_invitations" ADD COLUMN "tokenHash" TEXT;
ALTER TABLE "team_invitations" ADD COLUMN "sentAt" TIMESTAMPTZ(3);
ALTER TABLE "team_invitations" ADD COLUMN "sends" INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX "team_invitations_tokenHash_key" ON "team_invitations"("tokenHash");
