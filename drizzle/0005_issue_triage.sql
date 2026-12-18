CREATE TABLE "ai_calls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"purpose" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text,
	"input_sha256" text NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"items" integer DEFAULT 1 NOT NULL,
	"latency_ms" integer,
	"repository_id" bigint,
	"triage_run_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_calls_purpose_check" CHECK ("ai_calls"."purpose" in ('classify', 'judge_duplicates', 'embed')),
	CONSTRAINT "ai_calls_status_check" CHECK ("ai_calls"."status" in ('ok', 'cached', 'error'))
);
--> statement-breakpoint
CREATE TABLE "ai_response_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"response" jsonb NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_hit_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "duplicate_reviews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "duplicate_reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"candidate_issue_id" bigint NOT NULL,
	"decision" text NOT NULL,
	"suggestion_id" bigint,
	"reviewed_by_user_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_reviews_decision_check" CHECK ("duplicate_reviews"."decision" in ('confirmed', 'rejected')),
	CONSTRAINT "duplicate_reviews_distinct_issues" CHECK ("duplicate_reviews"."issue_id" <> "duplicate_reviews"."candidate_issue_id")
);
--> statement-breakpoint
CREATE TABLE "duplicate_suggestions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "duplicate_suggestions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"triage_run_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"candidate_issue_id" bigint NOT NULL,
	"rank" integer NOT NULL,
	"verdict" text NOT NULL,
	"confidence" text NOT NULL,
	"explanation" text NOT NULL,
	"shared_signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"differences" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"retrieval" jsonb NOT NULL,
	"vector_similarity" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_suggestions_verdict_check" CHECK ("duplicate_suggestions"."verdict" in ('duplicate', 'related', 'not_related', 'insufficient_evidence')),
	CONSTRAINT "duplicate_suggestions_confidence_check" CHECK ("duplicate_suggestions"."confidence" in ('low', 'medium', 'high'))
);
--> statement-breakpoint
CREATE TABLE "issue_embeddings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issue_embeddings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"issue_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"task_type" text NOT NULL,
	"source_sha256" text NOT NULL,
	"embedding" vector(768) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_triage_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issue_triage_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"phase" text DEFAULT 'pending' NOT NULL,
	"requested_by_user_id" text,
	"pipeline_version" text NOT NULL,
	"input_sha256" text NOT NULL,
	"workflow_run_id" text,
	"dispatched_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"waiting_until" timestamp with time zone,
	"wait_reason" text,
	"category" text,
	"summary" text,
	"symptoms" jsonb,
	"components" jsonb,
	"error_messages" jsonb,
	"suggested_priority" text,
	"priority_rationale" text,
	"missing_information" jsonb,
	"has_sufficient_detail" boolean,
	"classification_model" text,
	"classification_prompt_version" text,
	"duplicate_status" text,
	"duplicate_model" text,
	"duplicate_prompt_version" text,
	"embedding_model" text,
	"retrieval_version" text,
	"candidates_considered" integer,
	"ai_calls" integer DEFAULT 0 NOT NULL,
	"ai_cache_hits" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_triage_runs_trigger_check" CHECK ("issue_triage_runs"."trigger" in ('opened', 'edited', 'reopened', 'manual', 'sync')),
	CONSTRAINT "issue_triage_runs_status_check" CHECK ("issue_triage_runs"."status" in ('queued', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "issue_triage_runs_phase_check" CHECK ("issue_triage_runs"."phase" in ('pending', 'embedding', 'classifying', 'matching', 'done')),
	CONSTRAINT "issue_triage_runs_category_check" CHECK ("issue_triage_runs"."category" is null or "issue_triage_runs"."category" in ('bug', 'feature_request', 'documentation', 'question', 'other')),
	CONSTRAINT "issue_triage_runs_priority_check" CHECK ("issue_triage_runs"."suggested_priority" is null or "issue_triage_runs"."suggested_priority" in ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "issue_triage_runs_duplicate_status_check" CHECK ("issue_triage_runs"."duplicate_status" is null or "issue_triage_runs"."duplicate_status" in ('likely_duplicate', 'possibly_related', 'no_duplicates', 'insufficient_evidence'))
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issues_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"github_issue_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"state" text NOT NULL,
	"state_reason" text,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"author_login" text,
	"html_url" text NOT NULL,
	"comments_count" integer DEFAULT 0 NOT NULL,
	"content_sha256" text NOT NULL,
	"github_created_at" timestamp with time zone NOT NULL,
	"github_updated_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(body, '')), 'B')) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issues_github_issue_id_unique" UNIQUE("github_issue_id"),
	CONSTRAINT "issues_state_check" CHECK ("issues"."state" in ('open', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "issues_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "issues_sync_workflow_run_id" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "issues_sync_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "issues_sync_heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "issues_sync_error" text;--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_reviews" ADD CONSTRAINT "duplicate_reviews_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_reviews" ADD CONSTRAINT "duplicate_reviews_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_reviews" ADD CONSTRAINT "duplicate_reviews_candidate_issue_id_issues_id_fk" FOREIGN KEY ("candidate_issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_reviews" ADD CONSTRAINT "duplicate_reviews_suggestion_id_duplicate_suggestions_id_fk" FOREIGN KEY ("suggestion_id") REFERENCES "public"."duplicate_suggestions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_reviews" ADD CONSTRAINT "duplicate_reviews_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_suggestions" ADD CONSTRAINT "duplicate_suggestions_triage_run_id_issue_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."issue_triage_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_suggestions" ADD CONSTRAINT "duplicate_suggestions_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_suggestions" ADD CONSTRAINT "duplicate_suggestions_candidate_issue_id_issues_id_fk" FOREIGN KEY ("candidate_issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_embeddings" ADD CONSTRAINT "issue_embeddings_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_embeddings" ADD CONSTRAINT "issue_embeddings_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_triage_runs" ADD CONSTRAINT "issue_triage_runs_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_triage_runs" ADD CONSTRAINT "issue_triage_runs_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_triage_runs" ADD CONSTRAINT "issue_triage_runs_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_calls_created_idx" ON "ai_calls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_calls_run_idx" ON "ai_calls" USING btree ("triage_run_id");--> statement-breakpoint
CREATE INDEX "ai_response_cache_created_idx" ON "ai_response_cache" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "duplicate_reviews_pair_idx" ON "duplicate_reviews" USING btree ("issue_id","candidate_issue_id");--> statement-breakpoint
CREATE INDEX "duplicate_reviews_repository_idx" ON "duplicate_reviews" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "duplicate_suggestions_run_candidate_idx" ON "duplicate_suggestions" USING btree ("triage_run_id","candidate_issue_id");--> statement-breakpoint
CREATE INDEX "duplicate_suggestions_issue_idx" ON "duplicate_suggestions" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_embeddings_issue_model_idx" ON "issue_embeddings" USING btree ("issue_id","model","dimensions");--> statement-breakpoint
CREATE INDEX "issue_embeddings_repository_idx" ON "issue_embeddings" USING btree ("repository_id","model");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_triage_runs_one_active_per_issue" ON "issue_triage_runs" USING btree ("issue_id") WHERE "issue_triage_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "issue_triage_runs_issue_created_idx" ON "issue_triage_runs" USING btree ("issue_id","created_at");--> statement-breakpoint
CREATE INDEX "issue_triage_runs_status_idx" ON "issue_triage_runs" USING btree ("status","heartbeat_at");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_repository_number_idx" ON "issues" USING btree ("repository_id","number");--> statement-breakpoint
CREATE INDEX "issues_repository_created_idx" ON "issues" USING btree ("repository_id","github_created_at");--> statement-breakpoint
CREATE INDEX "issues_search_vector_idx" ON "issues" USING gin ("search_vector");