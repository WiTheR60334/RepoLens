-- Custom SQL migration: make audit_log append-only.
-- Any UPDATE or DELETE on audit_log raises an error, so audit history cannot
-- be rewritten by application code. (TRUNCATE by the table owner is still
-- possible and is reserved for manual operations.)
CREATE OR REPLACE FUNCTION audit_log_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();
