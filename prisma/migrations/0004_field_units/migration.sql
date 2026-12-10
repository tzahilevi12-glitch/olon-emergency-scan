-- DropTable
DROP TABLE "Team";

-- CreateTable
CREATE TABLE "ActiveFieldUnit" (
    "id" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "teamNo" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "partner" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActiveFieldUnit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ActiveFieldUnit_endedAt_idx" ON "ActiveFieldUnit"("endedAt");

-- CreateIndex
CREATE INDEX "ActiveFieldUnit_updatedAt_idx" ON "ActiveFieldUnit"("updatedAt");

