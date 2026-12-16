-- Nexum Pro: one Lemon Squeezy subscription per user, kept current by the
-- signed webhook (src/billing.ts). No foreign key: a webhook can name a user
-- whose row is written by another request; account deletion removes it.
CREATE TABLE "subscription" (
  "userId" TEXT PRIMARY KEY,
  "lsId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "variantId" TEXT,
  "renewsAt" TEXT,
  "endsAt" TEXT,
  "trialEndsAt" TEXT,
  "updatedAt" INTEGER NOT NULL
);
