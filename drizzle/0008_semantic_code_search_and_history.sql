CREATE TABLE "code_chunk_embeddings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "code_chunk_embeddings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"chunk_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"task_type" text NOT NULL,
	"source_sha256" text NOT NULL,
	"embedding" vector(768) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issue_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"github_event_id" bigint NOT NULL,
	"event" text NOT NULL,
	"actor_login" text,
	"commit_sha" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_events_github_event_id_unique" UNIQUE("github_event_id"),
	CONSTRAINT "issue_events_event_check" CHECK ("issue_events"."event" in ('closed', 'reopened', 'referenced'))
);
--> statement-breakpoint
CREATE TABLE "issue_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issue_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"target_kind" text NOT NULL,
	"target_ref" text NOT NULL,
	"relation" text NOT NULL,
	"origin" text NOT NULL,
	"occurred_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_links_target_kind_check" CHECK ("issue_links"."target_kind" in ('commit', 'pull_request')),
	CONSTRAINT "issue_links_relation_check" CHECK ("issue_links"."relation" in ('closed_by', 'referenced_by', 'fixes', 'mentions')),
	CONSTRAINT "issue_links_origin_check" CHECK ("issue_links"."origin" in ('github', 'extracted'))
);
--> statement-breakpoint
CREATE TABLE "repository_commits" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repository_commits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"message" text,
	"author_login" text,
	"committed_at" timestamp with time zone,
	"html_url" text NOT NULL,
	"changed_files" text[],
	"changed_file_count" integer,
	"details_fetched_at" timestamp with time zone,
	"details_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repository_pull_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repository_pull_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"merged_at" timestamp with time zone,
	"merge_commit_sha" text,
	"author_login" text,
	"html_url" text NOT NULL,
	"github_created_at" timestamp with time zone NOT NULL,
	"github_updated_at" timestamp with time zone NOT NULL,
	"changed_files" text[],
	"changed_file_count" integer,
	"details_fetched_at" timestamp with time zone,
	"details_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "history_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "history_sync_error" text;--> statement-breakpoint
ALTER TABLE "code_chunk_embeddings" ADD CONSTRAINT "code_chunk_embeddings_chunk_id_code_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."code_chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_chunk_embeddings" ADD CONSTRAINT "code_chunk_embeddings_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_commits" ADD CONSTRAINT "repository_commits_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_pull_requests" ADD CONSTRAINT "repository_pull_requests_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_chunk_embeddings_chunk_model_idx" ON "code_chunk_embeddings" USING btree ("chunk_id","model","dimensions");--> statement-breakpoint
CREATE INDEX "code_chunk_embeddings_repository_idx" ON "code_chunk_embeddings" USING btree ("repository_id","model");--> statement-breakpoint
CREATE INDEX "issue_events_repository_event_idx" ON "issue_events" USING btree ("repository_id","event");--> statement-breakpoint
CREATE INDEX "issue_events_issue_idx" ON "issue_events" USING btree ("issue_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_links_unique_idx" ON "issue_links" USING btree ("issue_id","target_kind","target_ref","relation");--> statement-breakpoint
CREATE INDEX "issue_links_target_idx" ON "issue_links" USING btree ("repository_id","target_kind","target_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_commits_repository_sha_idx" ON "repository_commits" USING btree ("repository_id","sha");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_pull_requests_repository_number_idx" ON "repository_pull_requests" USING btree ("repository_id","number");