BEGIN;

ALTER TABLE "issues"
  ADD COLUMN "createdBy" INTEGER,
  ADD COLUMN "storageById" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "issues_createdBy_idx" ON "issues" ("createdBy");
ALTER TABLE "issues"
  ADD CONSTRAINT "issues_createdBy_fkey"
  FOREIGN KEY ("createdBy") REFERENCES "auth_users" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
