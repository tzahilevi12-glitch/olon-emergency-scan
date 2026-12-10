-- CreateTable
CREATE TABLE "ShiftConfig" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "activeShiftCode" TEXT NOT NULL,
    "codeVersion" INTEGER NOT NULL DEFAULT 1,
    "secret" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShiftConfig_pkey" PRIMARY KEY ("id")
);

