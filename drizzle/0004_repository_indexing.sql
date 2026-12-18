CREATE TABLE "index_run_files" (
	"index_run_id" bigint NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"change" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	CONSTRAINT "index_run_files_index_run_id_path_pk" PRIMARY KEY("index_run_id","path"),
	CONSTRAINT "index_run_files_change_check" CHECK ("index_run_files"."change" in ('added', 'modified', 'deleted')),
	CONSTRAINT "index_run_files_status_check" CHECK ("index_run_files"."status" in ('pending', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "index_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "index_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"phase" text DEFAULT 'pending' NOT NULL,
	"requested_by_user_id" text,
	"requested_sha" text,
	"observed_sha_at_start" text,
	"workflow_run_id" text,
	"dispatched_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"default_branch" text,
	"base_commit_sha" text,
	"target_commit_sha" text,
	"target_tree_sha" text,
	"incremental" boolean DEFAULT false NOT NULL,
	"policy" jsonb,
	"files_in_tree" integer DEFAULT 0 NOT NULL,
	"files_excluded" integer DEFAULT 0 NOT NULL,
	"files_over_limit" integer DEFAULT 0 NOT NULL,
	"files_added" integer DEFAULT 0 NOT NULL,
	"files_modified" integer DEFAULT 0 NOT NULL,
	"files_deleted" integer DEFAULT 0 NOT NULL,
	"files_unchanged" integer DEFAULT 0 NOT NULL,
	"files_to_fetch" integer DEFAULT 0 NOT NULL,
	"files_indexed" integer DEFAULT 0 NOT NULL,
	"files_skipped" integer DEFAULT 0 NOT NULL,
	"files_failed" integer DEFAULT 0 NOT NULL,
	"bytes_fetched" bigint DEFAULT 0 NOT NULL,
	"github_requests" integer DEFAULT 0 NOT NULL,
	"tree_truncated" boolean DEFAULT false NOT NULL,
	"rate_limited_until" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "index_runs_trigger_check" CHECK ("index_runs"."trigger" in ('selection', 'push', 'manual', 'reconcile', 'retry')),
	CONSTRAINT "index_runs_status_check" CHECK ("index_runs"."status" in ('queued', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "index_runs_phase_check" CHECK ("index_runs"."phase" in ('pending', 'resolving', 'planning', 'fetching', 'finalizing', 'done'))
);
--> statement-breakpoint
CREATE TABLE "repository_files" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repository_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"content_sha256" text,
	"size_bytes" integer NOT NULL,
	"language" text,
	"category" text NOT NULL,
	"line_count" integer,
	"status" text NOT NULL,
	"skip_reason" text,
	"content" text,
	"extractor_version" integer NOT NULL,
	"commit_sha" text NOT NULL,
	"index_run_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_files_status_check" CHECK ("repository_files"."status" in ('indexed', 'skipped')),
	CONSTRAINT "repository_files_content_matches_status" CHECK (("repository_files"."status" = 'indexed' and "repository_files"."content" is not null) or ("repository_files"."status" = 'skipped' and "repository_files"."content" is null))
);
--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "indexed_tree_sha" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "indexed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "primary_language" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "size_kb" integer;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "topics" jsonb;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "github_pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "index_run_files" ADD CONSTRAINT "index_run_files_index_run_id_index_runs_id_fk" FOREIGN KEY ("index_run_id") REFERENCES "public"."index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_runs" ADD CONSTRAINT "index_runs_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_runs" ADD CONSTRAINT "index_runs_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_files" ADD CONSTRAINT "repository_files_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_files" ADD CONSTRAINT "repository_files_index_run_id_index_runs_id_fk" FOREIGN KEY ("index_run_id") REFERENCES "public"."index_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "index_run_files_pending_idx" ON "index_run_files" USING btree ("index_run_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "index_runs_one_active_per_repository" ON "index_runs" USING btree ("repository_id") WHERE "index_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "index_runs_repository_created_idx" ON "index_runs" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE INDEX "index_runs_status_idx" ON "index_runs" USING btree ("status","heartbeat_at");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_files_repository_path_idx" ON "repository_files" USING btree ("repository_id","path");