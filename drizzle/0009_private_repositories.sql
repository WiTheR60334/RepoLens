CREATE TABLE "repository_user_access" (
	"user_id" text NOT NULL,
	"repository_id" bigint NOT NULL,
	"permission" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "repository_user_access_user_id_repository_id_pk" PRIMARY KEY("user_id","repository_id"),
	CONSTRAINT "repository_user_access_permission_check" CHECK ("repository_user_access"."permission" in ('admin', 'write', 'read', 'none'))
);
--> statement-breakpoint
ALTER TABLE "repositories" DROP CONSTRAINT "repositories_selected_public_only";--> statement-breakpoint
ALTER TABLE "repository_user_access" ADD CONSTRAINT "repository_user_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_user_access" ADD CONSTRAINT "repository_user_access_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repository_user_access_repository_idx" ON "repository_user_access" USING btree ("repository_id");