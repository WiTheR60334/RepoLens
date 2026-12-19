CREATE TABLE "code_chunks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "code_chunks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"file_id" bigint NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text NOT NULL,
	"commit_sha" text NOT NULL,
	"start_line" integer NOT NULL,
	"end_line" integer NOT NULL,
	"content" text NOT NULL,
	"search_text" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
	"chunker_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_chunks_line_range_check" CHECK ("code_chunks"."start_line" >= 1 and "code_chunks"."end_line" >= "code_chunks"."start_line")
);
--> statement-breakpoint
CREATE TABLE "investigation_evidence" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "investigation_evidence_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"investigation_id" bigint NOT NULL,
	"evidence_key" text NOT NULL,
	"kind" text NOT NULL,
	"rank" integer NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"path" text,
	"start_line" integer,
	"end_line" integer,
	"commit_sha" text,
	"number" integer,
	"excerpt" text NOT NULL,
	"content_sha256" text NOT NULL,
	"signals" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"injection_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cited" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investigation_evidence_kind_check" CHECK ("investigation_evidence"."kind" in ('issue', 'comment', 'code', 'commit', 'pull_request'))
);
--> statement-breakpoint
CREATE TABLE "investigations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "investigations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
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
	"model" text,
	"prompt_version" text,
	"embedding_model" text,
	"retrieval_version" text,
	"chunker_version" integer,
	"validator_version" text,
	"evidence_sufficiency" text,
	"confidence" text,
	"report" jsonb,
	"model_output" jsonb,
	"validation" jsonb,
	"retrieval_stats" jsonb,
	"evidence_count" integer,
	"cited_evidence_count" integer,
	"ai_calls" integer DEFAULT 0 NOT NULL,
	"ai_cache_hits" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investigations_trigger_check" CHECK ("investigations"."trigger" in ('manual')),
	CONSTRAINT "investigations_status_check" CHECK ("investigations"."status" in ('queued', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "investigations_phase_check" CHECK ("investigations"."phase" in ('pending', 'preparing', 'gathering', 'analyzing', 'done')),
	CONSTRAINT "investigations_sufficiency_check" CHECK ("investigations"."evidence_sufficiency" is null or "investigations"."evidence_sufficiency" in ('sufficient', 'partial', 'insufficient')),
	CONSTRAINT "investigations_confidence_check" CHECK ("investigations"."confidence" is null or "investigations"."confidence" in ('low', 'medium', 'high'))
);
--> statement-breakpoint
ALTER TABLE "ai_calls" DROP CONSTRAINT "ai_calls_purpose_check";--> statement-breakpoint
ALTER TABLE "ai_calls" ADD COLUMN "investigation_id" bigint;--> statement-breakpoint
ALTER TABLE "code_chunks" ADD CONSTRAINT "code_chunks_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_chunks" ADD CONSTRAINT "code_chunks_file_id_repository_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."repository_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investigation_evidence" ADD CONSTRAINT "investigation_evidence_investigation_id_investigations_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investigations" ADD CONSTRAINT "investigations_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investigations" ADD CONSTRAINT "investigations_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investigations" ADD CONSTRAINT "investigations_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_chunks_file_start_idx" ON "code_chunks" USING btree ("file_id","start_line");--> statement-breakpoint
CREATE INDEX "code_chunks_repository_path_idx" ON "code_chunks" USING btree ("repository_id","path");--> statement-breakpoint
CREATE INDEX "code_chunks_search_vector_idx" ON "code_chunks" USING gin ("search_vector");--> statement-breakpoint
CREATE UNIQUE INDEX "investigation_evidence_key_idx" ON "investigation_evidence" USING btree ("investigation_id","evidence_key");--> statement-breakpoint
CREATE UNIQUE INDEX "investigations_one_active_per_issue" ON "investigations" USING btree ("issue_id") WHERE "investigations"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "investigations_issue_created_idx" ON "investigations" USING btree ("issue_id","created_at");--> statement-breakpoint
CREATE INDEX "investigations_status_idx" ON "investigations" USING btree ("status","heartbeat_at");--> statement-breakpoint
CREATE INDEX "ai_calls_investigation_idx" ON "ai_calls" USING btree ("investigation_id");--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_purpose_check" CHECK ("ai_calls"."purpose" in ('classify', 'judge_duplicates', 'embed', 'investigate'));