CREATE TABLE IF NOT EXISTS "content_views" (
	"key" text PRIMARY KEY,
	"count" bigint DEFAULT 0 NOT NULL,
	"updated_at" bigint
);
