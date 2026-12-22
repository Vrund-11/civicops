CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"category_rules_json" jsonb DEFAULT '{"categories":[],"keywords":[]}'::jsonb NOT NULL,
	"sla_rules_json" jsonb DEFAULT '{"low_hours":168,"medium_hours":72,"high_hours":24,"critical_hours":6}'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"department_id" uuid,
	"zone_id" uuid,
	"token_hash" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"accepted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"department_id" uuid,
	"zone_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chk_memberships_role" CHECK ("memberships"."role" IN ('citizen','officer','worker','supervisor','org_admin')),
	CONSTRAINT "chk_memberships_status" CHECK ("memberships"."status" IN ('active','inactive','suspended'))
);
--> statement-breakpoint
CREATE TABLE "organisation_counters" (
	"organisation_id" uuid NOT NULL,
	"counter_year" smallint NOT NULL,
	"last_value" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organisation_counters_organisation_id_counter_year_pk" PRIMARY KEY("organisation_id","counter_year")
);
--> statement-breakpoint
CREATE TABLE "organisations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings_json" jsonb DEFAULT '{"reopen_window_days":7,"max_reopens":2,"require_completion_evidence":true,"public_report_feed_enabled":false,"duplicate_radius_meters":150,"duplicate_window_days":14,"auto_assign_min_score":30}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chk_organisations_name_len" CHECK (char_length("organisations"."name") BETWEEN 2 AND 120),
	CONSTRAINT "chk_organisations_slug_fmt" CHECK ("organisations"."slug" ~ '^[a-z0-9-]+$'),
	CONSTRAINT "chk_organisations_status" CHECK ("organisations"."status" IN ('active','suspended'))
);
--> statement-breakpoint
CREATE TABLE "refresh_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"organisation_id" uuid,
	"family_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"replaced_by_id" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"user_agent_hash" text,
	"ip_prefix" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refresh_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"phone" text,
	"platform_role" text DEFAULT 'none' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chk_users_full_name_len" CHECK (char_length("users"."full_name") BETWEEN 1 AND 120),
	CONSTRAINT "chk_users_platform_role" CHECK ("users"."platform_role" IN ('none','platform_admin')),
	CONSTRAINT "chk_users_status" CHECK ("users"."status" IN ('active','invited','suspended'))
);
--> statement-breakpoint
CREATE TABLE "worker_profiles" (
	"membership_id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_active_tasks" smallint DEFAULT 5 NOT NULL,
	"home_zone_id" uuid,
	"last_lat" double precision,
	"last_lng" double precision,
	"available" boolean DEFAULT true NOT NULL,
	"shift_notes" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_worker_max_active_tasks" CHECK ("worker_profiles"."max_active_tasks" BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE "zones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"boundary_geometry" jsonb NOT NULL,
	"min_lat" double precision NOT NULL,
	"max_lat" double precision NOT NULL,
	"min_lng" double precision NOT NULL,
	"max_lng" double precision NOT NULL,
	"centroid_lat" double precision NOT NULL,
	"centroid_lng" double precision NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chk_zones_lat_bounds" CHECK (-90 <= "zones"."min_lat" AND "zones"."max_lat" <= 90 AND "zones"."min_lat" <= "zones"."max_lat"),
	CONSTRAINT "chk_zones_lng_bounds" CHECK (-180 <= "zones"."min_lng" AND "zones"."max_lng" <= 180 AND "zones"."min_lng" <= "zones"."max_lng")
);
--> statement-breakpoint
CREATE TABLE "ai_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"suggestion_type" text NOT NULL,
	"source" text NOT NULL,
	"model_name" text NOT NULL,
	"prompt_version" text NOT NULL,
	"suggested_category" text,
	"suggested_priority" text,
	"safety_flag_suggested" boolean DEFAULT false NOT NULL,
	"confidence" real,
	"explanation" text NOT NULL,
	"raw_output_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reviewer_id" uuid,
	"review_decision" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ai_suggestion_type" CHECK ("ai_suggestions"."suggestion_type" IN ('classification','duplicate_summary','daily_summary')),
	CONSTRAINT "chk_ai_source" CHECK ("ai_suggestions"."source" IN ('ollama','keyword_rules')),
	CONSTRAINT "chk_ai_review_decision" CHECK ("ai_suggestions"."review_decision" IS NULL OR "ai_suggestions"."review_decision" IN ('accepted','modified','rejected'))
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"assigned_by" uuid NOT NULL,
	"status" text NOT NULL,
	"assignment_mode" text NOT NULL,
	"score_snapshot_json" jsonb,
	"rejection_reason" text,
	"accepted_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_assignments_status" CHECK ("assignments"."status" IN ('assigned','accepted','in_progress','completed','rejected','reassigned','cancelled')),
	CONSTRAINT "chk_assignments_mode" CHECK ("assignments"."assignment_mode" IN ('manual','auto'))
);
--> statement-breakpoint
CREATE TABLE "report_attachments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"original_filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"checksum_sha256" text NOT NULL,
	"evidence_stage" text NOT NULL,
	"upload_status" text DEFAULT 'pending' NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "report_attachments_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "chk_attachments_size" CHECK ("report_attachments"."size_bytes" > 0 AND "report_attachments"."size_bytes" <= 10485760),
	CONSTRAINT "chk_attachments_stage" CHECK ("report_attachments"."evidence_stage" IN ('initial','progress','completion')),
	CONSTRAINT "chk_attachments_status" CHECK ("report_attachments"."upload_status" IN ('pending','verified','failed','expired'))
);
--> statement-breakpoint
CREATE TABLE "report_events" (
	"seq" bigserial NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"actor_id" uuid,
	"event_type" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"reason" text,
	"is_internal" boolean DEFAULT false NOT NULL,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_merges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"source_report_id" uuid NOT NULL,
	"canonical_report_id" uuid NOT NULL,
	"merged_by" uuid NOT NULL,
	"similarity_score" real,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_merges_source_report_id_unique" UNIQUE("source_report_id"),
	CONSTRAINT "chk_report_merges_distinct" CHECK ("report_merges"."source_report_id" <> "report_merges"."canonical_report_id")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"report_number" text NOT NULL,
	"reporter_id" uuid NOT NULL,
	"department_id" uuid,
	"zone_id" uuid,
	"category" text NOT NULL,
	"required_skill" text,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"safety_critical" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"location_text" text NOT NULL,
	"canonical_report_id" uuid,
	"due_at" timestamp with time zone,
	"triaged_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"sla_escalated_at" timestamp with time zone,
	"reopen_count" smallint DEFAULT 0 NOT NULL,
	"completion_notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chk_reports_title_len" CHECK (char_length("reports"."title") BETWEEN 4 AND 160),
	CONSTRAINT "chk_reports_desc_len" CHECK (char_length("reports"."description") BETWEEN 10 AND 4000),
	CONSTRAINT "chk_reports_priority" CHECK ("reports"."priority" IN ('low','medium','high','critical')),
	CONSTRAINT "chk_reports_status" CHECK ("reports"."status" IN ('submitted','triaged','assigned','accepted','in_progress','resolved_pending_verification','verified','rejected','reassignment_requested','blocked','reopened','cancelled')),
	CONSTRAINT "chk_reports_lat_lng_pair" CHECK (("reports"."latitude" IS NULL) = ("reports"."longitude" IS NULL)),
	CONSTRAINT "chk_reports_lat_range" CHECK ("reports"."latitude" IS NULL OR (-90 <= "reports"."latitude" AND "reports"."latitude" <= 90)),
	CONSTRAINT "chk_reports_lng_range" CHECK ("reports"."longitude" IS NULL OR (-180 <= "reports"."longitude" AND "reports"."longitude" <= 180))
);
--> statement-breakpoint
CREATE TABLE "daily_metrics" (
	"organisation_id" uuid NOT NULL,
	"metric_date" date NOT NULL,
	"department_id_key" uuid NOT NULL,
	"zone_id_key" uuid NOT NULL,
	"open_count" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"resolved_count" integer DEFAULT 0 NOT NULL,
	"verified_count" integer DEFAULT 0 NOT NULL,
	"reopened_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"sla_met_count" integer DEFAULT 0 NOT NULL,
	"sla_breached_count" integer DEFAULT 0 NOT NULL,
	"avg_triage_seconds" double precision,
	"avg_resolve_seconds" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_metrics_organisation_id_metric_date_department_id_key_zone_id_key_pk" PRIMARY KEY("organisation_id","metric_date","department_id_key","zone_id_key")
);
--> statement-breakpoint
CREATE TABLE "dead_letter_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"queue_name" text NOT NULL,
	"job_id" text NOT NULL,
	"job_name" text NOT NULL,
	"organisation_id" uuid,
	"payload_json" jsonb NOT NULL,
	"error_message" text NOT NULL,
	"attempts_made" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replayed_at" timestamp with time zone,
	"replayed_by" uuid
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"key" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"response_status" smallint,
	"response_json" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"report_id" uuid,
	"source_event_id" uuid,
	"channel" text NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delivery_status" text DEFAULT 'pending' NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organisation_id" uuid NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"payload_json" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_notification_preferences" (
	"organisation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"in_app_enabled" boolean DEFAULT true NOT NULL,
	"email_enabled" boolean DEFAULT true NOT NULL,
	"event_types_json" jsonb DEFAULT '{"report.created":true,"report.triaged":true,"assignment.created":true,"report.in_progress":false,"report.resolved_pending_verification":true,"report.verified":true,"report.reopened":true,"sla.escalated":true}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_notification_preferences_organisation_id_user_id_pk" PRIMARY KEY("organisation_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organisation_counters" ADD CONSTRAINT "organisation_counters_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_replaced_by_id_refresh_sessions_id_fk" FOREIGN KEY ("replaced_by_id") REFERENCES "public"."refresh_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_home_zone_id_zones_id_fk" FOREIGN KEY ("home_zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_worker_id_users_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_attachments" ADD CONSTRAINT "report_attachments_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_attachments" ADD CONSTRAINT "report_attachments_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_attachments" ADD CONSTRAINT "report_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_events" ADD CONSTRAINT "report_events_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_events" ADD CONSTRAINT "report_events_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_events" ADD CONSTRAINT "report_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_merges" ADD CONSTRAINT "report_merges_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_merges" ADD CONSTRAINT "report_merges_source_report_id_reports_id_fk" FOREIGN KEY ("source_report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_merges" ADD CONSTRAINT "report_merges_canonical_report_id_reports_id_fk" FOREIGN KEY ("canonical_report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_merges" ADD CONSTRAINT "report_merges_merged_by_users_id_fk" FOREIGN KEY ("merged_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_canonical_report_id_reports_id_fk" FOREIGN KEY ("canonical_report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD CONSTRAINT "daily_metrics_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_jobs" ADD CONSTRAINT "dead_letter_jobs_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_jobs" ADD CONSTRAINT "dead_letter_jobs_replayed_by_users_id_fk" FOREIGN KEY ("replayed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notification_preferences" ADD CONSTRAINT "user_notification_preferences_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notification_preferences" ADD CONSTRAINT "user_notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_departments_org_code_active" ON "departments" USING btree ("organisation_id","code") WHERE "departments"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_memberships_org_user_active" ON "memberships" USING btree ("organisation_id","user_id") WHERE "memberships"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_memberships_org_role_dept_status" ON "memberships" USING btree ("organisation_id","role","department_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_organisations_slug_active" ON "organisations" USING btree ("slug") WHERE "organisations"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_refresh_sessions_user_revoked" ON "refresh_sessions" USING btree ("user_id","revoked_at");--> statement-breakpoint
CREATE INDEX "idx_refresh_sessions_family" ON "refresh_sessions" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "idx_refresh_sessions_expires" ON "refresh_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_users_email_lower_active" ON "users" USING btree (lower("email")) WHERE "users"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_worker_profiles_org_zone_avail" ON "worker_profiles" USING btree ("organisation_id","home_zone_id","available");--> statement-breakpoint
CREATE INDEX "idx_worker_profiles_skills_gin" ON "worker_profiles" USING gin ("skills");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_zones_org_code_active" ON "zones" USING btree ("organisation_id","code") WHERE "zones"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ai_suggestions_classification_version" ON "ai_suggestions" USING btree ("report_id","suggestion_type","prompt_version") WHERE "ai_suggestions"."suggestion_type" = 'classification';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_assignments_one_active_per_report" ON "assignments" USING btree ("report_id") WHERE "assignments"."status" IN ('assigned','accepted','in_progress');--> statement-breakpoint
CREATE INDEX "idx_assignments_org_worker_status" ON "assignments" USING btree ("organisation_id","worker_id","status");--> statement-breakpoint
CREATE INDEX "idx_report_events_report_created_seq" ON "report_events" USING btree ("report_id","created_at","seq");--> statement-breakpoint
CREATE INDEX "idx_report_events_org_seq" ON "report_events" USING btree ("organisation_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_reports_org_number" ON "reports" USING btree ("organisation_id","report_number");--> statement-breakpoint
CREATE INDEX "idx_reports_org_status_created" ON "reports" USING btree ("organisation_id","status","created_at") WHERE "reports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reports_org_category_status" ON "reports" USING btree ("organisation_id","category","status") WHERE "reports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reports_org_dept_priority_due" ON "reports" USING btree ("organisation_id","department_id","priority","due_at") WHERE "reports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reports_org_zone_status_created" ON "reports" USING btree ("organisation_id","zone_id","status","created_at") WHERE "reports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reports_org_reporter_created" ON "reports" USING btree ("organisation_id","reporter_id","created_at") WHERE "reports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reports_org_geo_open" ON "reports" USING btree ("organisation_id","latitude","longitude") WHERE "reports"."deleted_at" IS NULL AND "reports"."latitude" IS NOT NULL AND "reports"."status" NOT IN ('verified','rejected','cancelled');--> statement-breakpoint
CREATE INDEX "idx_reports_org_sla_open" ON "reports" USING btree ("organisation_id","due_at") WHERE "reports"."deleted_at" IS NULL AND "reports"."sla_escalated_at" IS NULL AND "reports"."status" IN ('submitted','triaged','assigned','accepted','in_progress','reassignment_requested','blocked','reopened');--> statement-breakpoint
CREATE INDEX "idx_dlq_org_status_failed" ON "dead_letter_jobs" USING btree ("organisation_id","status","failed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_idempotency_scope" ON "idempotency_keys" USING btree ("organisation_id","key","actor_id","method","path");--> statement-breakpoint
CREATE INDEX "idx_idempotency_expires" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_notifications_dedup" ON "notifications" USING btree ("source_event_id","user_id","channel") WHERE "notifications"."source_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_notifications_org_user_read_created" ON "notifications" USING btree ("organisation_id","user_id","read_at","created_at");--> statement-breakpoint
CREATE INDEX "idx_outbox_pending_available" ON "outbox_events" USING btree ("status","available_at") WHERE "outbox_events"."status" IN ('pending','processing');