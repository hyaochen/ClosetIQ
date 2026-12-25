-- T-CL-030: AI hanger pictures. Additive only: new columns are nullable or have a default.
ALTER TABLE "ClothingImage" ADD COLUMN     "hangerAt" TIMESTAMP(3),
ADD COLUMN     "hangerCandidates" JSONB,
ADD COLUMN     "hangerError" TEXT,
ADD COLUMN     "hangerJobId" TEXT,
ADD COLUMN     "hangerPath" TEXT,
ADD COLUMN     "hangerRejected" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "hangerSeeds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "hangerShow" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "hangerStatus" TEXT NOT NULL DEFAULT 'NONE',
ADD COLUMN     "hangerThumbPath" TEXT;
