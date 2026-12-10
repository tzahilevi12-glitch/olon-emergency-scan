-- CreateEnum
CREATE TYPE "ForceStatus" AS ENUM ('NONE', 'ASSIGNED', 'ARRIVED');

-- CreateEnum
CREATE TYPE "AgencyStatus" AS ENUM ('NOT_CALLED', 'EN_ROUTE', 'ON_SCENE');

-- AlterTable
ALTER TABLE "Scene" ADD COLUMN     "address" TEXT,
ADD COLUMN     "city" "AgencyStatus" NOT NULL DEFAULT 'NOT_CALLED',
ADD COLUMN     "clearedAt" TIMESTAMP(3),
ADD COLUMN     "clearedBy" TEXT,
ADD COLUMN     "eod" "AgencyStatus" NOT NULL DEFAULT 'NOT_CALLED',
ADD COLUMN     "fire" "AgencyStatus" NOT NULL DEFAULT 'NOT_CALLED',
ADD COLUMN     "forceBy" TEXT,
ADD COLUMN     "forceMembers" TEXT,
ADD COLUMN     "forceStatus" "ForceStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "forceTeam" TEXT,
ADD COLUMN     "forceUnit" TEXT,
ADD COLUMN     "forceUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "mda" "AgencyStatus" NOT NULL DEFAULT 'NOT_CALLED',
ADD COLUMN     "streets" TEXT[] DEFAULT ARRAY[]::TEXT[],
ALTER COLUMN "radius" DROP NOT NULL;

-- AlterTable
ALTER TABLE "BuildingStatus" ADD COLUMN     "partner" TEXT,
ADD COLUMN     "unit" TEXT;

-- AlterTable
ALTER TABLE "StatusEvent" ADD COLUMN     "partner" TEXT,
ADD COLUMN     "unit" TEXT;

-- CreateTable
CREATE TABLE "SceneEvent" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "teamNo" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "partner" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SceneEvent_sceneId_createdAt_idx" ON "SceneEvent"("sceneId", "createdAt");

-- AddForeignKey
ALTER TABLE "SceneEvent" ADD CONSTRAINT "SceneEvent_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

