-- CreateTable
CREATE TABLE "PinStep" (
    "id" TEXT NOT NULL,
    "pinId" TEXT NOT NULL,
    "stepKey" TEXT NOT NULL,
    "title" TEXT,
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PinStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StepPhoto" (
    "id" TEXT NOT NULL,
    "pinId" TEXT NOT NULL,
    "stepKey" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StepPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PinStep_pinId_stepKey_key" ON "PinStep"("pinId", "stepKey");

-- CreateIndex
CREATE INDEX "PinStep_pinId_position_idx" ON "PinStep"("pinId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "StepPhoto_objectKey_key" ON "StepPhoto"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "StepPhoto_pinId_stepKey_key" ON "StepPhoto"("pinId", "stepKey");

-- CreateIndex
CREATE INDEX "StepPhoto_pinId_idx" ON "StepPhoto"("pinId");

-- AddForeignKey
ALTER TABLE "PinStep" ADD CONSTRAINT "PinStep_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StepPhoto" ADD CONSTRAINT "StepPhoto_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE;
