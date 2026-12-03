-- Two-step sign-in with an authenticator app (required for staff, optional for everyone else). Additive only.
ALTER TABLE "users" ADD COLUMN "totpSecretEnc" TEXT, ADD COLUMN "totpEnabledAt" TIMESTAMPTZ(3), ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "sessions" ADD COLUMN "mfaVerifiedAt" TIMESTAMPTZ(3);

CREATE TABLE "recovery_codes" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "recovery_codes_userId_idx" ON "recovery_codes"("userId");
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "mfa_challenges" (
    "id" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "admin" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mfa_challenges_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "mfa_challenges_userId_idx" ON "mfa_challenges"("userId");
ALTER TABLE "mfa_challenges" ADD CONSTRAINT "mfa_challenges_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
