CREATE TABLE "definition_tag_report_progress" (
    "reportHash" CHAR(64) NOT NULL,
    "processedCount" INTEGER NOT NULL,
    CONSTRAINT "definition_tag_report_progress_pkey" PRIMARY KEY ("reportHash")
);
