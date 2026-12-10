-- CreateEnum
CREATE TYPE "SimDamage" AS ENUM ('LIGHT', 'MEDIUM', 'SEVERE');

-- AlterTable
ALTER TABLE "Scene" ADD COLUMN     "isDrill" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "simBuildingId" TEXT,
ADD COLUMN     "simDamage" "SimDamage";

-- CreateTable
CREATE TABLE "SimState" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3),
    "startedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SimState_pkey" PRIMARY KEY ("id")
);

