CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "reports"
  ADD COLUMN IF NOT EXISTS "search_tsv" tsvector
  GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      coalesce("report_number", '') || ' ' ||
      coalesce("title", '') || ' ' ||
      coalesce("description", '') || ' ' ||
      coalesce("location_text", '')
    )
  ) STORED;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reports_search_tsv_gin"
  ON "reports" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reports_description_trgm_gin"
  ON "reports" USING gin ("description" gin_trgm_ops);
