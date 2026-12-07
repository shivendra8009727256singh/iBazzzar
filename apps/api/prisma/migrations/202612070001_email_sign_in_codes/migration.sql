-- Admin and staff sign in with a 6-digit code sent by email (replaces the authenticator app for them).
ALTER TABLE "mfa_challenges" ADD COLUMN "codeHash" TEXT;
ALTER TABLE "mfa_challenges" ADD COLUMN "codeSentAt" TIMESTAMPTZ(3);
ALTER TABLE "mfa_challenges" ADD COLUMN "codeSends" INTEGER NOT NULL DEFAULT 0;
