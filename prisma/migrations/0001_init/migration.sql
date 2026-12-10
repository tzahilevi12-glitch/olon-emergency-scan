-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ScanStatus" AS ENUM ('SCANNING', 'CLEAR', 'DAMAGE');

-- CreateTable
CREATE TABLE "Building" (
    "id" TEXT NOT NULL,
    "street" TEXT,
    "houseNumber" TEXT,
    "houseNum" INTEGER,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "name" TEXT,
    "levels" INTEGER,
    "nearLabel" TEXT,
    "source" TEXT NOT NULL DEFAULT 'osm',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Building_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Scene" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "centerLat" DOUBLE PRECISION NOT NULL,
    "centerLng" DOUBLE PRECISION NOT NULL,
    "radius" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "team" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "Scene_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BuildingStatus" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "status" "ScanStatus",
    "tags" TEXT[],
    "note" TEXT,
    "reporter" TEXT NOT NULL,
    "team" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BuildingStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatusEvent" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "status" "ScanStatus",
    "tags" TEXT[],
    "note" TEXT,
    "reporter" TEXT NOT NULL,
    "team" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Building_street_idx" ON "Building"("street");

-- CreateIndex
CREATE INDEX "Building_lat_lng_idx" ON "Building"("lat", "lng");

-- CreateIndex
CREATE INDEX "BuildingStatus_sceneId_updatedAt_idx" ON "BuildingStatus"("sceneId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BuildingStatus_sceneId_buildingId_key" ON "BuildingStatus"("sceneId", "buildingId");

-- CreateIndex
CREATE INDEX "StatusEvent_sceneId_buildingId_createdAt_idx" ON "StatusEvent"("sceneId", "buildingId", "createdAt");

-- AddForeignKey
ALTER TABLE "BuildingStatus" ADD CONSTRAINT "BuildingStatus_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuildingStatus" ADD CONSTRAINT "BuildingStatus_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatusEvent" ADD CONSTRAINT "StatusEvent_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatusEvent" ADD CONSTRAINT "StatusEvent_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

