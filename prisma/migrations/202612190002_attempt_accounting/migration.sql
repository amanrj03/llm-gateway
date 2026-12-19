ALTER TABLE "ProviderAttempt"
  ADD COLUMN "thinkingTokens" INTEGER,
  ADD COLUMN "cachedInputTokens" INTEGER,
  ADD COLUMN "totalTokens" INTEGER,
  ADD COLUMN "pricingSnapshot" JSONB,
  ADD CONSTRAINT "ProviderAttempt_detailed_counts" CHECK (
    "thinkingTokens" >= 0 AND "cachedInputTokens" >= 0 AND "totalTokens" >= 0
  );
