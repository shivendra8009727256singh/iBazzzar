-- Team members join by accepting an invitation instead of being added directly. Additive only.
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED');

CREATE TABLE "team_invitations" (
    "id" UUID NOT NULL,
    "organizationId" UUID,
    "storeId" UUID,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "invitedBy" UUID NOT NULL,
    "acceptedBy" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "respondedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "team_invitations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "team_invitations_email_status_idx" ON "team_invitations"("email", "status");
CREATE INDEX "team_invitations_organizationId_status_idx" ON "team_invitations"("organizationId", "status");
CREATE INDEX "team_invitations_storeId_status_idx" ON "team_invitations"("storeId", "status");
ALTER TABLE "team_invitations" ADD CONSTRAINT "team_invitations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "team_invitations" ADD CONSTRAINT "team_invitations_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "seller_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
