-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Status" AS ENUM ('pending', 'succeeded', 'failed');

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "keyHash" VARCHAR(64) NOT NULL,
    "keyPrefix" VARCHAR(16) NOT NULL,
    "requestLimit" INTEGER NOT NULL,
    "usedRequests" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ApiKey_budget" CHECK ("requestLimit" > 0 AND "usedRequests" BETWEEN 0 AND "requestLimit"),
    CONSTRAINT "ApiKey_digest" CHECK ("keyHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageLog" (
    "requestId" UUID NOT NULL,
    "apiKeyId" UUID NOT NULL,
    "status" "Status" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "UsageLog_completion" CHECK (("status" = 'pending') = ("completedAt" IS NULL)),
    CONSTRAINT "UsageLog_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "ProviderAttempt" (
    "requestId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "configuredModel" TEXT NOT NULL,
    "actualModel" TEXT,
    "status" "Status" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "latencyMs" INTEGER,
    "errorCode" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "estimatedCost" DECIMAL(20,10),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',

    CONSTRAINT "ProviderAttempt_number" CHECK ("attemptNumber" IN (1, 2)),
    CONSTRAINT "ProviderAttempt_counts" CHECK ("inputTokens" >= 0 AND "outputTokens" >= 0 AND "latencyMs" >= 0),
    CONSTRAINT "ProviderAttempt_cost" CHECK ("currency" = 'USD' AND "estimatedCost" >= 0 AND "estimatedCost" <> 'NaN'),
    CONSTRAINT "ProviderAttempt_pkey" PRIMARY KEY ("requestId","attemptNumber")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "UsageLog_apiKeyId_createdAt_idx" ON "UsageLog"("apiKeyId", "createdAt");

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderAttempt" ADD CONSTRAINT "ProviderAttempt_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "UsageLog"("requestId") ON DELETE RESTRICT ON UPDATE CASCADE;
