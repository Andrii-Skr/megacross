ALTER TABLE "scanword_template_generation_jobs" ADD COLUMN "issueState" JSONB;

CREATE TABLE "scanword_issue_templates" (
  "id" UUID PRIMARY KEY,
  "name" VARCHAR(120) NOT NULL,
  "createdBy" INTEGER NOT NULL,
  "layout" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE INDEX "scanword_issue_templates_updatedAt_idx" ON "scanword_issue_templates"("updatedAt");

CREATE TABLE "scanword_issue_template_sources" (
  "id" UUID PRIMARY KEY,
  "userId" INTEGER NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "typeCode" CHAR(1) NOT NULL,
  "content" BYTEA NOT NULL,
  "digest" CHAR(64) NOT NULL,
  "shared" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "scanword_issue_template_sources_userId_name_digest_key"
  ON "scanword_issue_template_sources"("userId", "name", "digest");
