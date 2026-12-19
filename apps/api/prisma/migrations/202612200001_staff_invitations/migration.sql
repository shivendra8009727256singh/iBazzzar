-- Invitations to IBazzzar's own staff, apart from store and business invitations (older code never sees them).
-- The Admin role can't be offered: the database refuses it too.
CREATE TABLE "staff_invitations" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "roles" "StaffRole"[],
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "tokenHash" TEXT,
    "sentAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sends" INTEGER NOT NULL DEFAULT 1,
    "invitedBy" UUID NOT NULL,
    "acceptedBy" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "respondedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "staff_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "staff_invitations_roles" CHECK ("roles" IS NOT NULL AND cardinality("roles") BETWEEN 1 AND 3 AND NOT ('ADMIN' = ANY("roles")))
);
CREATE UNIQUE INDEX "staff_invitations_tokenHash_key" ON "staff_invitations"("tokenHash");
CREATE INDEX "staff_invitations_email_status_idx" ON "staff_invitations"("email", "status");
