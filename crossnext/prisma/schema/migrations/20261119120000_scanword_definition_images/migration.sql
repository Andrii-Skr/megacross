CREATE TABLE "scanword_definition_images" (
    "id" BIGSERIAL NOT NULL,
    "opredId" BIGINT NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(120) NOT NULL,
    "storageRelPath" VARCHAR(255) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "aspectRatio" DECIMAL(12,6) NOT NULL,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scanword_definition_images_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scanword_definition_images_opredId_fkey"
        FOREIGN KEY ("opredId") REFERENCES "opred_v"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "scanword_definition_images_opredId_sha256_key"
    ON "scanword_definition_images"("opredId", "sha256");
