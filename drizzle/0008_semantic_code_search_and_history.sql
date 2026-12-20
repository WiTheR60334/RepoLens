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
ALTER TABLE "code_chunk_embeddings" ADD CONSTRAINT "code_chunk_embeddings_chunk_id_code_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."code_chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_chunk_embeddings" ADD CONSTRAINT "code_chunk_embeddings_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_chunk_embeddings_chunk_model_idx" ON "code_chunk_embeddings" USING btree ("chunk_id","model","dimensions");--> statement-breakpoint
CREATE INDEX "code_chunk_embeddings_repository_idx" ON "code_chunk_embeddings" USING btree ("repository_id","model");