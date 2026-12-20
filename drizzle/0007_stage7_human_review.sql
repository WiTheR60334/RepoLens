CREATE TABLE "ai_feedback" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_feedback_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"target_type" text NOT NULL,
	"triage_run_id" bigint,
	"investigation_id" bigint,
	"user_id" text NOT NULL,
	"verdict" text NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"corrected_category" text,
	"corrected_priority" text,
	"note" text,
	"ai_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_feedback_target_check" CHECK (("ai_feedback"."target_type" = 'classification' and "ai_feedback"."triage_run_id" is not null and "ai_feedback"."investigation_id" is null) or ("ai_feedback"."target_type" = 'investigation' and "ai_feedback"."investigation_id" is not null and "ai_feedback"."triage_run_id" is null)),
	CONSTRAINT "ai_feedback_verdict_check" CHECK ("ai_feedback"."verdict" in ('accurate', 'partially_accurate', 'inaccurate'))
);
--> statement-breakpoint
CREATE TABLE "comment_proposals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "comment_proposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"source_key" text NOT NULL,
	"investigation_id" bigint,
	"triage_run_id" bigint,
	"duplicate_review_id" bigint,
	"generated_body" text NOT NULL,
	"body" text NOT NULL,
	"body_sha256" text NOT NULL,
	"marker" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by_user_id" text,
	"edited_by_user_id" text,
	"edited_at" timestamp with time zone,
	"approved_by_user_id" text,
	"approved_at" timestamp with time zone,
	"rejected_by_user_id" text,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"publish_started_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"retry_after" timestamp with time zone,
	"github_comment_id" bigint,
	"github_comment_url" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_proposals_github_comment_id_unique" UNIQUE("github_comment_id"),
	CONSTRAINT "comment_proposals_kind_check" CHECK ("comment_proposals"."kind" in ('investigation_summary', 'missing_information', 'duplicate_notice')),
	CONSTRAINT "comment_proposals_status_check" CHECK ("comment_proposals"."status" in ('pending', 'rejected', 'publishing', 'published', 'failed')),
	CONSTRAINT "comment_proposals_published_check" CHECK (("comment_proposals"."status" = 'published') = ("comment_proposals"."github_comment_id" is not null)),
	CONSTRAINT "comment_proposals_body_length_check" CHECK (char_length("comment_proposals"."body") between 1 and 60000)
);
--> statement-breakpoint
CREATE TABLE "reanalysis_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reanalysis_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"target" text NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"requested_by_user_id" text,
	"previous_triage_run_id" bigint,
	"previous_investigation_id" bigint,
	"triage_run_id" bigint,
	"investigation_id" bigint,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reanalysis_requests_target_check" CHECK ("reanalysis_requests"."target" in ('triage', 'investigation')),
	CONSTRAINT "reanalysis_requests_reason_check" CHECK ("reanalysis_requests"."reason" in ('incorrect_result', 'incomplete_result', 'new_information', 'other')),
	CONSTRAINT "reanalysis_requests_outcome_check" CHECK ("reanalysis_requests"."outcome" in ('queued', 'already_active'))
);
--> statement-breakpoint
ALTER TABLE "issue_triage_runs" ADD COLUMN "bypass_ai_cache" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_triage_run_id_issue_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."issue_triage_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_investigation_id_investigations_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_investigation_id_investigations_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_triage_run_id_issue_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."issue_triage_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_duplicate_review_id_duplicate_reviews_id_fk" FOREIGN KEY ("duplicate_review_id") REFERENCES "public"."duplicate_reviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_edited_by_user_id_users_id_fk" FOREIGN KEY ("edited_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_proposals" ADD CONSTRAINT "comment_proposals_rejected_by_user_id_users_id_fk" FOREIGN KEY ("rejected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_previous_triage_run_id_issue_triage_runs_id_fk" FOREIGN KEY ("previous_triage_run_id") REFERENCES "public"."issue_triage_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_previous_investigation_id_investigations_id_fk" FOREIGN KEY ("previous_investigation_id") REFERENCES "public"."investigations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_triage_run_id_issue_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."issue_triage_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reanalysis_requests" ADD CONSTRAINT "reanalysis_requests_investigation_id_investigations_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_feedback_triage_user_idx" ON "ai_feedback" USING btree ("triage_run_id","user_id") WHERE "ai_feedback"."triage_run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_feedback_investigation_user_idx" ON "ai_feedback" USING btree ("investigation_id","user_id") WHERE "ai_feedback"."investigation_id" is not null;--> statement-breakpoint
CREATE INDEX "ai_feedback_repository_idx" ON "ai_feedback" USING btree ("repository_id","target_type");--> statement-breakpoint
CREATE INDEX "ai_feedback_issue_idx" ON "ai_feedback" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comment_proposals_open_source_idx" ON "comment_proposals" USING btree ("source_key") WHERE "comment_proposals"."status" <> 'rejected';--> statement-breakpoint
CREATE UNIQUE INDEX "comment_proposals_marker_idx" ON "comment_proposals" USING btree ("marker");--> statement-breakpoint
CREATE INDEX "comment_proposals_issue_idx" ON "comment_proposals" USING btree ("issue_id","created_at");--> statement-breakpoint
CREATE INDEX "comment_proposals_repository_status_idx" ON "comment_proposals" USING btree ("repository_id","status");--> statement-breakpoint
CREATE INDEX "reanalysis_requests_issue_idx" ON "reanalysis_requests" USING btree ("issue_id","created_at");