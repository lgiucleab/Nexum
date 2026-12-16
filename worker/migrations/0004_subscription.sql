-- Nexum Pro: one Stripe subscription per user, kept current by the signed
-- webhook (src/billing.ts). No foreign key: a webhook can name a user whose
-- row is written by another request; account deletion removes it.
CREATE TABLE "subscription" (
  "userId" TEXT PRIMARY KEY,
  "stripeId" TEXT NOT NULL,
  "customerId" TEXT,
  "status" TEXT NOT NULL,
  "priceId" TEXT,
  "renewsAt" TEXT,
  "endsAt" TEXT,
  "trialEndsAt" TEXT,
  "updatedAt" INTEGER NOT NULL
);
