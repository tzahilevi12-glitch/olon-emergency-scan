-- AlterTable
ALTER TABLE "ShiftConfig" ADD COLUMN     "commanderPin" TEXT,
ADD COLUMN     "commanderPinAt" TIMESTAMP(3),
ADD COLUMN     "commanderPinEnv" TEXT;

