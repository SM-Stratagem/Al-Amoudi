-- Al Amoudi Control Center engine schema.
--
-- Rebased 9 December 2026 for the ESSAY Group restructure: the product went
-- from one company to a group of companies, each with its own stores and
-- branches, so freezing the old shape and appending migrations would have
-- meant carrying a single-company model forever. Every deployment is seeded
-- from scratch (`--reset` drops and recreates), so this file is the schema.
-- §16.3 rule 5 resumes from here: append, do not edit in place.
-- Markers: {{PK}} auto id, {{NUM}} float, {{INT}} big integer.
-- Dates ISO text (YYYY-MM-DD), months YYYY-MM, timestamps epoch ms,
-- booleans 0/1.  Unknown is NULL, never 0.

-- ====================================================  group & companies
--
-- One row per trading company. The group itself (ESSAY) is a row too, with
-- parent NULL, so a brand, a logo and a scope can hang off it like any
-- other. Everything downstream carries company_code; group figures are the
-- roll-up, never a separate copy of the numbers.

CREATE TABLE IF NOT EXISTS companies (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  short_name TEXT,
  parent_code TEXT,                -- NULL for the group itself
  kind TEXT NOT NULL DEFAULT 'company',   -- group | company
  -- branding: the same three values the shell writes onto <html>
  brand TEXT,
  brand_ink TEXT,
  brand_deep TEXT,
  logo_url TEXT,
  mark_url TEXT,
  currency TEXT NOT NULL DEFAULT 'AED',
  timezone TEXT NOT NULL DEFAULT 'Asia/Dubai',
  trade_licence TEXT,
  vat_trn TEXT,
  active {{INT}} NOT NULL DEFAULT 1,
  sort_order {{INT}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_companies_parent ON companies (parent_code);

-- ======================================================  people & access

CREATE TABLE IF NOT EXISTS users (
  id {{PK}},
  email TEXT UNIQUE,           -- optional: most staff sign in by username

  name TEXT NOT NULL,
  role TEXT NOT NULL,
  password_hash TEXT,
  password_salt TEXT,
  active {{INT}} NOT NULL DEFAULT 1,
  two_factor_secret TEXT,
  two_factor_enabled {{INT}} NOT NULL DEFAULT 0,
  failed_attempts {{INT}} NOT NULL DEFAULT 0,
  locked_until {{INT}},
  ai_app_access {{INT}} NOT NULL DEFAULT 0,
  created_at {{INT}} NOT NULL,
  last_seen_at {{INT}}
);

CREATE TABLE IF NOT EXISTS user_scope (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  kind TEXT NOT NULL,          -- company | region | location | customer
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_user_scope_user ON user_scope (user_id);

CREATE TABLE IF NOT EXISTS roles (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  built_in {{INT}} NOT NULL DEFAULT 0,
  permissions TEXT NOT NULL    -- comma separated
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id {{INT}} NOT NULL,
  created_at {{INT}} NOT NULL,
  expires_at {{INT}} NOT NULL,
  device TEXT,
  last_used_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS recovery_codes (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  code_hash TEXT NOT NULL,
  used_at {{INT}}
);

-- =============================================================  settings

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at {{INT}},
  updated_by {{INT}}
);

CREATE TABLE IF NOT EXISTS setting_history (
  id {{PK}},
  key TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  at {{INT}} NOT NULL,
  by_user {{INT}},
  by_name TEXT
);
CREATE INDEX IF NOT EXISTS ix_setting_history_key ON setting_history (key, at);

-- ==========================================================  the network

CREATE TABLE IF NOT EXISTS locations (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  company_code TEXT NOT NULL,      -- which trading company this belongs to
  name TEXT NOT NULL,
  kind TEXT NOT NULL,              -- cdc | store | branch | van | internal
  internal_kind TEXT,              -- damage | core | packing
  region TEXT,
  stated_region TEXT,              -- what the name says, when it disagrees
  city TEXT,
  lat {{NUM}},
  lng {{NUM}},
  currency TEXT,
  timezone TEXT,
  is_hub {{INT}} NOT NULL DEFAULT 0,
  tracked_balance {{INT}} NOT NULL DEFAULT 1,
  report_day {{INT}},
  opened_on TEXT,
  supplies_from TEXT,              -- parent depot code for a branch
  active {{INT}} NOT NULL DEFAULT 1,
  source_stock TEXT,
  source_sales TEXT,
  source_returns TEXT,
  allow_fallback {{INT}} NOT NULL DEFAULT 1,
  stopped_reporting_on TEXT
);
CREATE INDEX IF NOT EXISTS ix_locations_company ON locations (company_code);
CREATE INDEX IF NOT EXISTS ix_locations_kind ON locations (kind, region);

-- ===============================================================  parts

CREATE TABLE IF NOT EXISTS parts (
  id {{PK}},
  part_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  part_group TEXT NOT NULL,
  sub_group TEXT,
  brand TEXT,
  oem_refs TEXT,                   -- comma separated
  barcode TEXT,
  unit TEXT NOT NULL DEFAULT 'EA', -- EA | SET | L | KG
  pack_inner {{INT}},
  pack_outer {{INT}},
  weight_kg {{NUM}},
  volume_m3 {{NUM}},
  hazmat {{INT}} NOT NULL DEFAULT 0,
  supplier_code TEXT,
  list_price {{NUM}},
  trade_price {{NUM}},
  cost {{NUM}},
  core_charge {{NUM}},
  is_reman {{INT}} NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'current',  -- current|superseded|obsolete|nla|upcoming
  superseded_by TEXT,
  movement_class TEXT,             -- typed by a person
  suggested_class TEXT,            -- worked out from demand
  launched_on TEXT,
  obsoleted_on TEXT,
  production_days {{INT}},
  image_url TEXT,
  created_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_parts_group ON parts (part_group);
CREATE INDEX IF NOT EXISTS ix_parts_status ON parts (status);
CREATE INDEX IF NOT EXISTS ix_parts_supplier ON parts (supplier_code);
CREATE INDEX IF NOT EXISTS ix_parts_superseded ON parts (superseded_by);
CREATE INDEX IF NOT EXISTS ix_parts_barcode ON parts (barcode);

CREATE TABLE IF NOT EXISTS part_groups (
  name TEXT PRIMARY KEY,
  production_days {{INT}},
  transit_days {{INT}},
  service_level {{NUM}},
  ageing_days {{INT}},
  service_frequency {{NUM}}
);

CREATE TABLE IF NOT EXISTS vehicles (
  id {{PK}},
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  variant TEXT,
  year_from {{INT}},
  year_to {{INT}},
  engine_code TEXT,
  body_type TEXT,
  fuel TEXT,
  parc_count {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_vehicles_make ON vehicles (make, model);

CREATE TABLE IF NOT EXISTS fitment (
  id {{PK}},
  part_no TEXT NOT NULL,
  vehicle_id {{INT}} NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS ix_fitment_part ON fitment (part_no);
CREATE INDEX IF NOT EXISTS ix_fitment_vehicle ON fitment (vehicle_id);

CREATE TABLE IF NOT EXISTS suppliers (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  country TEXT,
  usual_mode TEXT NOT NULL DEFAULT 'sea',
  terms TEXT,
  min_order_value {{NUM}},
  currency TEXT,
  contact_name TEXT,
  contact_email TEXT,
  active {{INT}} NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS supplier_lead_times (
  id {{PK}},
  supplier_code TEXT NOT NULL,
  mode TEXT NOT NULL,
  production_days {{INT}},
  transit_days {{INT}},
  freight_per_kg {{NUM}},
  source TEXT NOT NULL DEFAULT 'configured'   -- configured|observed|part|group|standard
);
CREATE INDEX IF NOT EXISTS ix_slt_supplier ON supplier_lead_times (supplier_code, mode);

-- ===========================================================  customers

CREATE TABLE IF NOT EXISTS customers (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,              -- workshop|garage|fleet|dealer|retail_chain|counter_cash
  tier TEXT,
  region TEXT,
  owner_user {{INT}},
  credit_limit {{NUM}},
  credit_used {{NUM}},
  overdue_value {{NUM}},
  terms TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  consignment {{INT}} NOT NULL DEFAULT 0,
  rebate_pct {{NUM}},
  settlement_pct {{NUM}},
  commission_pct {{NUM}},
  crm_id TEXT,
  erp_id TEXT,
  created_at {{INT}},
  last_order_on TEXT,
  next_followup_on TEXT,
  last_contact_on TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS ix_customers_region ON customers (region);
CREATE INDEX IF NOT EXISTS ix_customers_type ON customers (type);

CREATE TABLE IF NOT EXISTS customer_sites (
  id {{PK}},
  customer_code TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  region TEXT,
  city TEXT,
  lat {{NUM}},
  lng {{NUM}}
);
CREATE INDEX IF NOT EXISTS ix_sites_customer ON customer_sites (customer_code);

CREATE TABLE IF NOT EXISTS contacts (
  id {{PK}},
  customer_code TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT,
  email TEXT,
  phone TEXT,
  is_primary {{INT}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_contacts_customer ON contacts (customer_code);

CREATE TABLE IF NOT EXISTS activities (
  id {{PK}},
  customer_code TEXT NOT NULL,
  at {{INT}} NOT NULL,
  kind TEXT NOT NULL,
  note TEXT,
  by_user {{INT}},
  by_name TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS ix_activities_customer ON activities (customer_code, at);

-- =============================================================  movement

CREATE TABLE IF NOT EXISTS movements (
  id {{PK}},
  date TEXT NOT NULL,
  month TEXT NOT NULL,
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  kind TEXT NOT NULL,              -- receipt|issue|sale|return|transfer|adjust|core
  qty {{NUM}} NOT NULL,            -- signed
  value {{NUM}},
  cost_value {{NUM}},
  customer_code TEXT,
  salesman_code TEXT,              -- who sold it; NULL for non-sale movements
  ref TEXT,
  source TEXT NOT NULL DEFAULT 'erp',
  return_kind TEXT                 -- wrong_part | core
);
CREATE INDEX IF NOT EXISTS ix_mv_month ON movements (month);
CREATE INDEX IF NOT EXISTS ix_mv_part_month ON movements (part_no, month);
CREATE INDEX IF NOT EXISTS ix_mv_loc_month ON movements (location_code, month);
CREATE INDEX IF NOT EXISTS ix_mv_cust_month ON movements (customer_code, month);
CREATE INDEX IF NOT EXISTS ix_mv_kind ON movements (kind, month);

-- Pre-aggregated monthly facts.  The pages read these; movements stay the
-- record of truth.  Rebuilt by the plan worker, so never hand-edited.
CREATE TABLE IF NOT EXISTS fact_month (
  id {{PK}},
  month TEXT NOT NULL,
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  hits {{INT}} NOT NULL DEFAULT 0,       -- separate demand lines
  units {{NUM}} NOT NULL DEFAULT 0,
  value {{NUM}},
  cost_value {{NUM}},
  receipts {{NUM}} NOT NULL DEFAULT 0,
  returns_units {{NUM}} NOT NULL DEFAULT 0,
  stockout_days {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_fact_month ON fact_month (month, part_no, location_code);
CREATE INDEX IF NOT EXISTS ix_fact_month_loc ON fact_month (location_code, month);
CREATE INDEX IF NOT EXISTS ix_fact_month_part ON fact_month (part_no, month);

CREATE TABLE IF NOT EXISTS stock_lines (
  id {{PK}},
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  on_hand {{NUM}},
  on_order {{NUM}},
  allocated {{NUM}},
  counted_on TEXT,
  min_shelf {{NUM}},
  max_shelf {{NUM}},
  last_demand_on TEXT,
  last_receipt_on TEXT,
  carries {{INT}} NOT NULL DEFAULT 0,
  source TEXT,
  as_of TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_stock_lines ON stock_lines (part_no, location_code);
CREATE INDEX IF NOT EXISTS ix_stock_loc ON stock_lines (location_code);

CREATE TABLE IF NOT EXISTS stock_age (
  id {{PK}},
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  bucket TEXT NOT NULL,            -- 0-30 | 31-90 | 91-180 | 181-365 | 365+
  units {{NUM}} NOT NULL,
  basis TEXT NOT NULL DEFAULT 'estimate'   -- fifo | estimate
);
CREATE INDEX IF NOT EXISTS ix_stock_age ON stock_age (location_code, bucket);

-- ============================================================  shipments

CREATE TABLE IF NOT EXISTS shipments (
  id {{PK}},
  ref TEXT NOT NULL UNIQUE,
  supplier_code TEXT,
  mode TEXT NOT NULL,
  stage TEXT NOT NULL,
  destination TEXT,
  ordered_on TEXT,
  ship_on TEXT,
  eta TEXT,
  received_on TEXT,
  container TEXT,
  carrier TEXT,
  tracking TEXT,
  freight_cost {{NUM}},
  stage_set_by {{INT}},
  stage_set_at {{INT}},
  created_at {{INT}},
  notes TEXT
);
CREATE INDEX IF NOT EXISTS ix_shipments_stage ON shipments (stage);
CREATE INDEX IF NOT EXISTS ix_shipments_supplier ON shipments (supplier_code);

CREATE TABLE IF NOT EXISTS shipment_lines (
  id {{PK}},
  shipment_ref TEXT NOT NULL,
  part_no TEXT NOT NULL,
  qty {{NUM}} NOT NULL,
  received_qty {{NUM}} NOT NULL DEFAULT 0,
  unit_cost {{NUM}},
  production_days {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_shipment_lines ON shipment_lines (shipment_ref);

CREATE TABLE IF NOT EXISTS transfers (
  id {{PK}},
  ref TEXT NOT NULL UNIQUE,
  from_code TEXT NOT NULL,
  to_code TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'requested',
  reason TEXT,
  requested_at {{INT}},
  requested_by {{INT}},
  agreed_at {{INT}},
  picked_at {{INT}},
  sent_at {{INT}},
  received_at {{INT}}
);

CREATE TABLE IF NOT EXISTS transfer_lines (
  id {{PK}},
  transfer_ref TEXT NOT NULL,
  part_no TEXT NOT NULL,
  qty {{NUM}} NOT NULL,
  received_qty {{NUM}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_transfer_lines ON transfer_lines (transfer_ref);

-- ===========================================================  the plan

CREATE TABLE IF NOT EXISTS plan_lines (
  id {{PK}},
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  supplier_code TEXT,
  run_id {{INT}} NOT NULL,
  monthly_demand {{NUM}},
  daily_demand {{NUM}},
  on_hand {{NUM}},
  on_order {{NUM}},
  cover_days {{NUM}},
  lead_days {{INT}},
  lead_source TEXT,
  safety_units {{NUM}},
  target_units {{NUM}},
  suggested_qty {{NUM}},
  pack_size {{INT}},
  mode TEXT,
  mode_reason TEXT,
  urgency TEXT,
  reason TEXT,
  runs_out_on TEXT,
  arrives_on TEXT,
  forecast_method TEXT,
  service_level {{NUM}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_plan_lines ON plan_lines (part_no, location_code);
CREATE INDEX IF NOT EXISTS ix_plan_supplier ON plan_lines (supplier_code);
CREATE INDEX IF NOT EXISTS ix_plan_urgency ON plan_lines (urgency);

CREATE TABLE IF NOT EXISTS plan_runs (
  id {{PK}},
  started_at {{INT}} NOT NULL,
  finished_at {{INT}},
  lines_written {{INT}},
  inputs TEXT,
  outcome TEXT
);

CREATE TABLE IF NOT EXISTS reorder_drafts (
  id {{PK}},
  supplier_code TEXT NOT NULL,
  part_no TEXT NOT NULL,
  location_code TEXT NOT NULL,
  qty {{NUM}},
  reason_for_change TEXT,
  updated_at {{INT}},
  updated_by {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_reorder_draft ON reorder_drafts (supplier_code, part_no, location_code);

CREATE TABLE IF NOT EXISTS approvals (
  id {{PK}},
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  approved_by {{INT}},
  approved_name TEXT,
  approved_at {{INT}},
  plan_qty {{NUM}},
  approved_qty {{NUM}},
  reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_approvals ON approvals (kind, ref);

-- =========================================================  lost sales

CREATE TABLE IF NOT EXISTS lost_sales (
  id {{PK}},
  date TEXT NOT NULL,
  month TEXT NOT NULL,
  part_no TEXT,
  free_text TEXT,
  location_code TEXT NOT NULL,
  qty {{NUM}} NOT NULL,
  reason TEXT NOT NULL,
  customer_code TEXT,
  captured_by {{INT}},
  captured_name TEXT,
  note TEXT,
  created_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_lost_month ON lost_sales (month);
CREATE INDEX IF NOT EXISTS ix_lost_part ON lost_sales (part_no);
CREATE INDEX IF NOT EXISTS ix_lost_loc ON lost_sales (location_code, month);

-- =====================================================  returns & cores

CREATE TABLE IF NOT EXISTS cores (
  id {{PK}},
  part_no TEXT NOT NULL,
  customer_code TEXT NOT NULL,
  location_code TEXT,
  sold_on TEXT NOT NULL,
  due_qty {{NUM}} NOT NULL,
  returned_qty {{NUM}} NOT NULL DEFAULT 0,
  core_charge {{NUM}},
  returned_on TEXT
);
CREATE INDEX IF NOT EXISTS ix_cores_customer ON cores (customer_code);
CREATE INDEX IF NOT EXISTS ix_cores_part ON cores (part_no);

-- ===============================================================  tasks

CREATE TABLE IF NOT EXISTS tasks (
  id {{PK}},
  title TEXT NOT NULL,
  why TEXT,
  details TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'todo',
  due_on TEXT,
  assignee {{INT}},
  created_by {{INT}},
  created_at {{INT}} NOT NULL,
  updated_at {{INT}},
  completed_at {{INT}},
  link_kind TEXT,
  link_ref TEXT,
  link_label TEXT,
  source_list TEXT,
  dedupe_key TEXT,
  recurring_id {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_tasks_assignee ON tasks (assignee, status);
CREATE INDEX IF NOT EXISTS ix_tasks_due ON tasks (due_on);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tasks_dedupe ON tasks (dedupe_key);

CREATE TABLE IF NOT EXISTS task_comments (
  id {{PK}},
  task_id {{INT}} NOT NULL,
  at {{INT}} NOT NULL,
  by_user {{INT}},
  by_name TEXT,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_task_comments ON task_comments (task_id, at);

CREATE TABLE IF NOT EXISTS task_events (
  id {{PK}},
  task_id {{INT}} NOT NULL,
  at {{INT}} NOT NULL,
  by_name TEXT,
  what TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_task_events ON task_events (task_id, at);

CREATE TABLE IF NOT EXISTS recurring_rules (
  id {{PK}},
  title TEXT NOT NULL,
  cadence TEXT NOT NULL,
  assignee {{INT}},
  priority TEXT,
  paused {{INT}} NOT NULL DEFAULT 0,
  last_run_period TEXT,
  created_at {{INT}}
);

CREATE TABLE IF NOT EXISTS kpis (
  id {{PK}},
  kpi_key TEXT NOT NULL,
  user_id {{INT}} NOT NULL,
  target {{NUM}},
  created_at {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_kpis ON kpis (kpi_key, user_id);

CREATE TABLE IF NOT EXISTS kpi_snapshots (
  id {{PK}},
  kpi_key TEXT NOT NULL,
  user_id {{INT}} NOT NULL,
  date TEXT NOT NULL,
  value {{NUM}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_kpi_snap ON kpi_snapshots (kpi_key, user_id, date);

-- ===========================================================  budgets

CREATE TABLE IF NOT EXISTS budgets (
  id {{PK}},
  month TEXT NOT NULL,
  dimension TEXT NOT NULL,       -- region|customer|group|supplier|company
  key TEXT NOT NULL,
  units {{NUM}},
  value {{NUM}},
  updated_at {{INT}},
  updated_by {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_budgets ON budgets (month, dimension, key);

-- Running costs (rent, salaries...) by company and month: what was planned and
-- what was spent, both typed in. The kinds are a Settings list.
CREATE TABLE IF NOT EXISTS running_costs (
  id {{PK}},
  month TEXT NOT NULL,
  company_code TEXT NOT NULL,
  kind TEXT NOT NULL,
  budget {{NUM}},
  spent {{NUM}},
  note TEXT,
  updated_at {{INT}},
  updated_by {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_running_costs ON running_costs (company_code, month, kind);

-- =============================================================  pricing

CREATE TABLE IF NOT EXISTS price_rules (
  id {{PK}},
  scope TEXT NOT NULL,           -- tier|customer|part|group
  tier TEXT,
  customer_code TEXT,
  part_no TEXT,
  part_group TEXT,
  discount_pct {{NUM}},
  price {{NUM}},
  precedence {{INT}} NOT NULL,
  updated_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_price_rules ON price_rules (scope, precedence);

CREATE TABLE IF NOT EXISTS price_history (
  id {{PK}},
  part_no TEXT NOT NULL,
  at {{INT}} NOT NULL,
  field TEXT NOT NULL,
  old_value {{NUM}},
  new_value {{NUM}},
  by_name TEXT
);
CREATE INDEX IF NOT EXISTS ix_price_history ON price_history (part_no, at);

-- ===============================================  msl (minimum shelf stock)

CREATE TABLE IF NOT EXISTS msl_rules (
  id {{PK}},
  scope TEXT NOT NULL,           -- region|branch|customer|group|class|part
  region TEXT,
  location_code TEXT,
  customer_code TEXT,
  part_group TEXT,
  movement_class TEXT,
  part_no TEXT,
  min_units {{NUM}} NOT NULL,
  precedence {{INT}} NOT NULL,
  source TEXT,
  updated_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_msl_scope ON msl_rules (scope, precedence);

-- =========================================================  data & feeds

CREATE TABLE IF NOT EXISTS feeds (
  id {{PK}},
  source TEXT NOT NULL,
  location_code TEXT,
  month TEXT NOT NULL,
  state TEXT NOT NULL,           -- received|bulk|late|missing|not_due|not_started|quiet
  received_on TEXT,
  rows_in {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_feeds ON feeds (source, location_code, month);

CREATE TABLE IF NOT EXISTS imports (
  id {{PK}},
  kind TEXT NOT NULL,
  filename TEXT,
  fingerprint TEXT,
  at {{INT}} NOT NULL,
  by_user {{INT}},
  by_name TEXT,
  rows_in {{INT}},
  rows_accepted {{INT}},
  rows_rejected {{INT}},
  state TEXT NOT NULL DEFAULT 'done',
  undone_at {{INT}},
  note TEXT
);
CREATE INDEX IF NOT EXISTS ix_imports_at ON imports (at);

CREATE TABLE IF NOT EXISTS unmatched_items (
  id {{PK}},
  source TEXT NOT NULL,
  external_code TEXT NOT NULL,
  description TEXT,
  units {{NUM}},
  suggested_part TEXT,
  confidence {{NUM}},
  matched_part TEXT,
  matched_at {{INT}},
  first_seen {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_unmatched ON unmatched_items (source, matched_part);

CREATE TABLE IF NOT EXISTS quality_acks (
  id {{PK}},
  check_key TEXT NOT NULL UNIQUE,
  note TEXT,
  at {{INT}},
  by_name TEXT
);

CREATE TABLE IF NOT EXISTS corrections (
  id {{PK}},
  subject TEXT NOT NULL,
  subject_ref TEXT NOT NULL,
  field TEXT NOT NULL,
  period TEXT,
  old_value {{NUM}},
  new_value {{NUM}},
  reason TEXT NOT NULL,
  at {{INT}} NOT NULL,
  by_user {{INT}},
  by_name TEXT,
  undone_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_corrections ON corrections (subject, subject_ref);

-- =======================================================  connectors

CREATE TABLE IF NOT EXISTS connectors (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  enabled {{INT}} NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  last_run_at {{INT}},
  last_reason TEXT,
  write_enabled {{INT}} NOT NULL DEFAULT 0,
  secret_cipher TEXT,
  config TEXT
);

CREATE TABLE IF NOT EXISTS connector_runs (
  id {{PK}},
  connector TEXT NOT NULL,
  kind TEXT NOT NULL,
  started_at {{INT}} NOT NULL,
  finished_at {{INT}},
  rows_in {{INT}},
  rows_rejected {{INT}},
  outcome TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_connector_runs ON connector_runs (connector, started_at);

CREATE TABLE IF NOT EXISTS connector_mappings (
  id {{PK}},
  connector TEXT NOT NULL,
  kind TEXT NOT NULL,
  our_field TEXT NOT NULL,
  their_field TEXT,
  confirmed {{INT}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_connector_mappings ON connector_mappings (connector, kind);

CREATE TABLE IF NOT EXISTS staged_rows (
  id {{PK}},
  connector TEXT NOT NULL,
  kind TEXT NOT NULL,
  run_id {{INT}} NOT NULL,
  external_id TEXT,
  period TEXT,
  payload TEXT,
  published {{INT}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_staged ON staged_rows (connector, kind, run_id);
-- No unique index on (connector, kind, external_id, period): a staging area
-- stages the same line again every time it is re-sent. This file re-runs on
-- every boot, so creating that index here and dropping it further down made
-- the second boot fail as soon as a line had been staged twice.

-- ==============================================  audit, ops, notifications

CREATE TABLE IF NOT EXISTS audit (
  id {{PK}},
  at {{INT}} NOT NULL,
  user_id {{INT}},
  user_name TEXT,
  role TEXT,
  via TEXT,
  -- Which company the action was taken against. In a group, "who changed
  -- what" is only half an answer without it.
  company_code TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  outcome TEXT NOT NULL DEFAULT 'ok',
  -- Enough to tell one session from another when something is disputed.
  ip TEXT
);
CREATE INDEX IF NOT EXISTS ix_audit_at ON audit (at);
CREATE INDEX IF NOT EXISTS ix_audit_action ON audit (action, at);
CREATE INDEX IF NOT EXISTS ix_audit_company ON audit (company_code, at);
CREATE INDEX IF NOT EXISTS ix_audit_user ON audit (user_id, at);

CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  route TEXT NOT NULL,
  at {{INT}} NOT NULL,
  response TEXT
);

CREATE TABLE IF NOT EXISTS errors (
  id {{PK}},
  at {{INT}} NOT NULL,
  route TEXT,
  message TEXT NOT NULL,
  status {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_errors_at ON errors (at);

CREATE TABLE IF NOT EXISTS jobs (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  every TEXT NOT NULL,
  last_run_at {{INT}},
  duration_ms {{INT}},
  outcome TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  at {{INT}} NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link_kind TEXT,
  link_ref TEXT,
  read_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_notifications ON notifications (user_id, read_at);

CREATE TABLE IF NOT EXISTS ai_runs (
  id {{PK}},
  at {{INT}} NOT NULL,
  user_id {{INT}},
  user_name TEXT,
  question TEXT NOT NULL,
  answer TEXT,
  model TEXT,
  lookups {{INT}},
  tokens_in {{INT}},
  tokens_out {{INT}},
  cost_usd {{NUM}},
  elapsed_ms {{INT}},
  transcript TEXT,
  page_context TEXT
);
CREATE INDEX IF NOT EXISTS ix_ai_runs ON ai_runs (at);

CREATE TABLE IF NOT EXISTS insights (
  id {{PK}},
  page TEXT NOT NULL,
  filters TEXT,
  scope_key TEXT NOT NULL,
  at {{INT}} NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_insights ON insights (page, scope_key);

CREATE TABLE IF NOT EXISTS dashboard_prefs (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  panel TEXT NOT NULL,
  hidden {{INT}} NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dashboard_prefs ON dashboard_prefs (user_id, panel);

-- ---------------------------------------------------------------------------
-- Migration 0002: indexes the slow paths needed once the data got real.
-- §16.3 rule 5 keeps the schema above frozen; new work is appended, never
-- edited in place.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS ix_mv_part_loc_kind ON movements (part_no, location_code, kind);
CREATE INDEX IF NOT EXISTS ix_stock_lines_onhand ON stock_lines (location_code, on_hand);
CREATE INDEX IF NOT EXISTS ix_stock_age_part_loc ON stock_age (part_no, location_code);
CREATE INDEX IF NOT EXISTS ix_shipment_lines_part ON shipment_lines (part_no);
CREATE INDEX IF NOT EXISTS ix_cores_outstanding ON cores (customer_code, part_no);
CREATE INDEX IF NOT EXISTS ix_fact_month_month_loc ON fact_month (month, location_code);

-- =========================================================  people (HR ops)
--
-- Separate from `users`, which is who can sign in. An employee is somebody
-- the group employs: a salesman on the counter appears here and usually not
-- in users at all. Pay is deliberately a band, not a figure — the demo has
-- no business holding salaries, and a band answers the questions anybody
-- actually asks of an operations dashboard.

CREATE TABLE IF NOT EXISTS employees (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  company_code TEXT NOT NULL,
  location_code TEXT,
  role TEXT NOT NULL,              -- salesman | storeman | driver | manager | admin | accounts
  is_salesman {{INT}} NOT NULL DEFAULT 0,
  started_on TEXT,
  ended_on TEXT,                   -- NULL while employed
  status TEXT NOT NULL DEFAULT 'active',  -- active | on_leave | left
  monthly_target {{NUM}},          -- sales target, salesmen only
  pay_band TEXT,                   -- a band, never a salary
  leave_days_year {{NUM}},
  leave_days_taken {{NUM}},
  visa_expires_on TEXT,            -- the one date a UAE operation must not miss
  phone TEXT,
  manager_code TEXT
);
CREATE INDEX IF NOT EXISTS ix_employees_company ON employees (company_code);
CREATE INDEX IF NOT EXISTS ix_employees_location ON employees (location_code);
CREATE INDEX IF NOT EXISTS ix_employees_salesman ON employees (is_salesman, status);

CREATE TABLE IF NOT EXISTS attendance (
  id {{PK}},
  employee_code TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,            -- present | absent | leave | off | sick
  hours {{NUM}},
  late_minutes {{INT}},
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_attendance ON attendance (employee_code, date);
CREATE INDEX IF NOT EXISTS ix_attendance_date ON attendance (date);

CREATE TABLE IF NOT EXISTS leave_requests (
  id {{PK}},
  ref TEXT NOT NULL UNIQUE,
  employee_code TEXT NOT NULL,
  kind TEXT NOT NULL,              -- annual | sick | unpaid | emergency
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  days {{NUM}} NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested',  -- requested | approved | refused | cancelled
  requested_on TEXT NOT NULL,
  decided_on TEXT,
  decided_by TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_leave_employee ON leave_requests (employee_code, status);
CREATE INDEX IF NOT EXISTS ix_leave_status ON leave_requests (status, from_date);

-- Daily sales by salesman is read straight off movements, so there is no
-- summary table to drift. This index is what makes that read fast.
CREATE INDEX IF NOT EXISTS ix_mv_salesman_date ON movements (salesman_code, date);
CREATE INDEX IF NOT EXISTS ix_mv_date_kind ON movements (date, kind);

-- =====================================================  SKU lists (watch)
--
-- Migration 0003. The counter does not ask about one part; it asks about
-- the twelve a fleet customer is about to order, or the forty a supplier
-- has just repriced. A list is a saved set of part numbers that every
-- screen can answer for at once, and the thing people actually paste in is
-- a column out of a spreadsheet.
--
-- Deliberately not a table of figures: a list holds part numbers and
-- nothing else, and every number against it is read live. A saved figure
-- is a figure that goes stale without telling anybody.

CREATE TABLE IF NOT EXISTS sku_lists (
  id {{PK}},
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  note TEXT,
  company_code TEXT,
  owner_user {{INT}},
  shared {{INT}} NOT NULL DEFAULT 0,     -- 1 = everyone who may see the company
  created_at {{INT}} NOT NULL,
  updated_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_sku_lists_owner ON sku_lists (owner_user);

CREATE TABLE IF NOT EXISTS sku_list_items (
  id {{PK}},
  list_code TEXT NOT NULL,
  part_no TEXT NOT NULL,
  note TEXT,
  added_at {{INT}} NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_sku_list_items ON sku_list_items (list_code, part_no);
CREATE INDEX IF NOT EXISTS ix_sku_list_items_part ON sku_list_items (part_no);

-- ---------------------------------------------------------------- 0004 --
-- Keys for an outside agent.
--
-- A key is a second way in for ONE person: it carries their permissions and
-- their scope, nothing more, so a key handed to an assistant can never see
-- more than the person who made it. Only the hash is stored, so a lost key
-- is replaced rather than recovered — the same rule as a password.
--
-- `scopes` is a comma-separated narrowing, never a widening: "read" keeps a
-- key to GET routes. An empty value means the person's own access, whole.

CREATE TABLE IF NOT EXISTS api_keys (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,          -- the first few characters, so a key is recognisable in a list
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT 'read',
  created_at {{INT}} NOT NULL,
  created_by_name TEXT,
  expires_at {{INT}},
  last_used_at {{INT}},
  last_used_route TEXT,
  uses {{INT}} NOT NULL DEFAULT 0,
  revoked_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_api_keys_user ON api_keys (user_id);

-- ---------------------------------------------------------------- 0005 --
-- Which import put a code on the unmatched list.
--
-- Undoing an import said "the figures it brought in no longer count" and
-- then left every queued code exactly where it was, because nothing tied a
-- queued row to the import that made it. Upload the right file afterwards
-- and the same codes queue a second time, so the units sitting outside the
-- figures roughly double — and that total is what a storeman reads to judge
-- how much demand the figures are missing.
--
-- Nullable on purpose. Rows already on the list came from a feed or from the
-- seeder, belong to no import, and no undo may touch them.

ALTER TABLE unmatched_items ADD COLUMN import_id {{INT}};
CREATE INDEX IF NOT EXISTS ix_unmatched_import ON unmatched_items (import_id);

-- One row per code per import, so the same code arriving twice in one file
-- updates what the queue says rather than queueing itself again. A NULL
-- import_id never collides on either engine, which is what leaves the older
-- rows alone.
CREATE UNIQUE INDEX IF NOT EXISTS ux_unmatched_import ON unmatched_items (import_id, external_code);

-- ---------------------------------------------------------------- 0006 --
-- A reward scheme kept in a spreadsheet, held as it was written.
--
-- `kpi_snapshots` is one number per key per date, which is the right shape
-- for a figure the engine works out and the wrong shape for this. A month
-- here carries a gate, a status and a note beside its figures, and the status
-- is a decision somebody made rather than a calculation. Flattened into
-- snapshots the decision is lost and the figure starts to look computed.
--
-- Every row names its `source`, so nobody later reads a bonus figure typed
-- into a spreadsheet as something this system measured. Nothing in these
-- tables is recomputed on the way in: the sheet's own answers are stored
-- even where they contradict each other, because smoothing them over would
-- be this product picking somebody's bonus out of two conflicting rows.

CREATE TABLE IF NOT EXISTS kpi_tracker_months (
  id {{PK}},
  source TEXT NOT NULL,            -- the file it was read out of
  import_id {{INT}},
  employee_name TEXT NOT NULL,     -- as the sheet writes it
  employee_code TEXT,              -- NULL when nobody on the employee file matches
  company_code TEXT,               -- NULL when the sheet's store matches no company
  store_name TEXT,                 -- as the sheet writes it
  month TEXT NOT NULL,             -- YYYY-MM
  target_pct {{NUM}},
  gate TEXT,                       -- Pass | Fail
  margin_3m_pct {{NUM}},
  cost_of_sales {{NUM}},
  purchases {{NUM}},
  status TEXT,                     -- Eligible | Review: the business's decision
  note TEXT,
  -- The sheet's own formula for `status`, verbatim, where it carries one.
  -- Stored as text and never executed: it is evidence of what was decided,
  -- not a rule this system runs.
  status_formula TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_kpi_tracker_months
  ON kpi_tracker_months (source, employee_name, month);
CREATE INDEX IF NOT EXISTS ix_kpi_tracker_months_co ON kpi_tracker_months (company_code, month);

-- The tracker prints a percentage against target for every month and states
-- the two figures underneath it for exactly one. That one month gets them;
-- the other eleven keep NULL, because a percentage with nothing under it is
-- not the same fact as a percentage with its working shown.
-- Added after the table, so a database that already has it gains the columns
-- rather than needing a rebuild; `migrate` makes ADD COLUMN re-runnable.
ALTER TABLE kpi_tracker_months ADD COLUMN sales_target {{NUM}};
ALTER TABLE kpi_tracker_months ADD COLUMN sales_achieved {{NUM}};

CREATE TABLE IF NOT EXISTS kpi_tracker_periods (
  id {{PK}},
  source TEXT NOT NULL,
  import_id {{INT}},
  employee_name TEXT NOT NULL,
  employee_code TEXT,
  company_code TEXT,
  period_type TEXT NOT NULL,       -- the label, which need not match the span
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  span_months {{INT}},             -- measured from the dates, never from the label
  months_observed {{INT}},
  eligible_months {{INT}},
  review_months {{INT}},
  recent_status TEXT,
  reward_eligible TEXT,            -- YES | NO, as the sheet writes it
  answer_formula TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_kpi_tracker_periods
  ON kpi_tracker_periods (source, employee_name, period_type, period_start, period_end);

-- What the import measured about the sheet, in the words a person reads.
--
-- A caveat that lives only in the console is a caveat nobody reads: the Al
-- Amoudi import learned that the hard way. These rows hold what the import
-- measured — the two reward rows that disagree, the month the money columns
-- change basis at, what the status column does and does not follow from, and
-- the person the sheet names who is on nobody's employee file — so the page
-- that shows the figures can carry them beside the figures.
CREATE TABLE IF NOT EXISTS kpi_tracker_defects (
  id {{PK}},
  source TEXT NOT NULL,
  import_id {{INT}},
  kind TEXT NOT NULL,              -- contradiction | basis_break | status_rule | unmatched
  company_code TEXT,
  subject TEXT NOT NULL,           -- who, or which column, it is about
  month TEXT,                      -- the month it happens at, where it happens at one
  headline TEXT NOT NULL,
  detail TEXT NOT NULL,
  measure {{NUM}},                 -- the size of what was measured, for sorting
  found_at {{INT}} NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_kpi_tracker_defects_import ON kpi_tracker_defects (import_id);

-- ---------------------------------------------------------------- 0007 --
-- KPIs measured, not invented.
--
-- Until now the only thing that ever wrote `kpi_snapshots` was the seeder,
-- with random numbers, and nothing replaced them once real data arrived —
-- so a KPI card read the same whatever the business did. A snapshot now
-- names where its figure came from, and carries the reason when there is
-- no figure, so a measured number and a seeded one can always be told apart.
-- A snapshot is dated by the day its figures describe, not the day it was
-- taken, so a feed that has stopped never grows new history.

ALTER TABLE kpi_snapshots ADD COLUMN source TEXT;
ALTER TABLE kpi_snapshots ADD COLUMN reason TEXT;
ALTER TABLE kpi_snapshots ADD COLUMN measured_at {{INT}};

-- A finding on the reward sheet is measured one person at a time, so it is
-- kept against that person. Without it, every finding on the sheet showed on
-- every person's page — one man's contradictory bonus rows under another's
-- name. Rows from before this column read as the whole sheet's.
ALTER TABLE kpi_tracker_defects ADD COLUMN employee_name TEXT;

-- ---------------------------------------------------------------- 0008 --
-- People as a module of its own: an employee signs in for themselves.
--
-- A sign-in and an employee record were two different things with nothing
-- between them, so nobody on the shop floor could book their own leave or
-- check themselves in. `users.employee_code` is that link: one login, one
-- employee, and every self-service route answers for that employee only.

ALTER TABLE users ADD COLUMN employee_code TEXT;

-- A request for a paper from HR: a salary certificate, an NOC, a letter for
-- the bank. HR moves it on; the employee sees where it has got to.
CREATE TABLE IF NOT EXISTS doc_requests (
  id {{PK}},
  ref TEXT NOT NULL UNIQUE,
  employee_code TEXT NOT NULL,
  kind TEXT NOT NULL,              -- salary_certificate | employment_letter | noc_travel | salary_transfer | experience_letter | payslip | passport_release
  addressed_to TEXT,               -- "To whom it may concern", a bank, an embassy
  purpose TEXT,
  needed_by TEXT,
  status TEXT NOT NULL DEFAULT 'requested',  -- requested | in_progress | ready | collected | refused | cancelled
  requested_at {{INT}} NOT NULL,
  updated_at {{INT}},
  handled_by TEXT,
  hr_note TEXT
);
CREATE INDEX IF NOT EXISTS ix_docreq_employee ON doc_requests (employee_code, status);
CREATE INDEX IF NOT EXISTS ix_docreq_status ON doc_requests (status, requested_at);

-- Every check-in and check-out, as it happened. The day's attendance row is
-- worked out from these; these are never rewritten. `verified_by` says how
-- the person was known to be at the store: the store's network, their
-- phone's position, or an HR correction — and `reason` when it was none.
CREATE TABLE IF NOT EXISTS clock_events (
  id {{PK}},
  employee_code TEXT NOT NULL,
  at {{INT}} NOT NULL,
  date TEXT NOT NULL,              -- the local day it counts for
  kind TEXT NOT NULL,              -- in | out
  location_code TEXT,
  verified_by TEXT,                -- network | gps | hr | NULL when it was not
  ip TEXT,
  lat {{NUM}},
  lng {{NUM}},
  accuracy_m {{NUM}},
  distance_m {{NUM}},
  reason TEXT,
  entered_by TEXT                  -- NULL when the person did it themselves
);
CREATE INDEX IF NOT EXISTS ix_clock_employee ON clock_events (employee_code, at);
CREATE INDEX IF NOT EXISTS ix_clock_date ON clock_events (date);

-- A store's internet connection, as the outside world sees it. A browser
-- cannot read the name of the Wi-Fi it is on, but every request from a
-- phone on the store's Wi-Fi arrives from the store's own public address,
-- and that is what a check-in is matched against.
CREATE TABLE IF NOT EXISTS location_networks (
  id {{PK}},
  location_code TEXT NOT NULL,
  address TEXT NOT NULL,           -- an IP address, or an IPv4 range as a.b.c.d/nn
  label TEXT,
  added_by TEXT,
  added_at {{INT}} NOT NULL,
  last_matched_at {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_location_networks ON location_networks (location_code, address);

-- A one-time link to set a password: an invitation, or a reset an
-- administrator made. Stored hashed, like a session; good once.
CREATE TABLE IF NOT EXISTS password_tokens (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,           -- invite | reset
  created_at {{INT}} NOT NULL,
  expires_at {{INT}} NOT NULL,
  used_at {{INT}},
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS ix_password_tokens_user ON password_tokens (user_id);

-- A sales report as the ERP printed it: one period, sales by division and
-- salesman. The ledger records what parts COST; this is the only place real
-- selling prices come from, so it is kept whole rather than folded away.
CREATE TABLE IF NOT EXISTS sales_reports (
  id {{PK}},
  import_id {{INT}},
  company_code TEXT NOT NULL,
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  filename TEXT,
  qty {{NUM}},
  sales {{NUM}},
  cost {{NUM}},
  loaded_at {{INT}} NOT NULL,
  loaded_by TEXT
);
CREATE INDEX IF NOT EXISTS ix_sales_reports_company ON sales_reports (company_code, period_to);

CREATE TABLE IF NOT EXISTS sales_report_lines (
  id {{PK}},
  report_id {{INT}} NOT NULL,
  company_code TEXT NOT NULL,
  location_code TEXT,
  salesman_code TEXT,              -- as the report prints it, e.g. 014
  salesman_name TEXT,
  employee_code TEXT,              -- the employee record it was filed under
  qty {{NUM}},
  sales {{NUM}},
  cost {{NUM}}
);
CREATE INDEX IF NOT EXISTS ix_sales_report_lines ON sales_report_lines (report_id);

-- Where an employee record came from: a sales report, or a person in the
-- app. Empty for the demonstration staff, which is how they are told apart.
ALTER TABLE employees ADD COLUMN source TEXT;

-- Who raised a leave request (the employee, or HR on their behalf), and what
-- HR said when deciding it — kept apart from the employee's own reason,
-- which a decision used to overwrite.
ALTER TABLE leave_requests ADD COLUMN requested_by TEXT;
ALTER TABLE leave_requests ADD COLUMN decision_note TEXT;

-- ===== stream A: data lifecycle =====
-- The store's own code in the ERP (Wisdom's branch or warehouse id), so an
-- imported row lands on the right store whatever our code for it is. Empty
-- until somebody types it in on the Locations page.
ALTER TABLE locations ADD COLUMN erp_code TEXT;

-- ===== stream F: Wisdom ingestion (staging, publish, cursors, undo) =====
--
-- Wisdom 9 has no API, so an on-premises reader pulls from a read-only SQL
-- account and pushes batches to `POST ingest/batch`. Everything from the
-- moment a batch arrives is here: it is staged row by row, checked, and the
-- good rows are published into the live tables in one transaction while the
-- rest wait in quarantine with a reason. See docs/WISDOM-CONNECT.md.

-- Wisdom's own name for a store or warehouse is locations.erp_code, added
-- in the data lifecycle block above.

-- A movement's identity in the system it came from: company, document and
-- line. A re-sent line updates the row it already made instead of adding a
-- second one, which is what makes a re-run change nothing. NULL for rows
-- from before this column (the seeder, the Al Amoudi ledger); two NULLs
-- never collide on either engine.
ALTER TABLE movements ADD COLUMN ext_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_movements_ext ON movements (source, ext_ref);

-- Which Data Centre import wrote a row, so undoing the import removes what
-- it published. NULL for anything else: a later Wisdom batch that rewrites a
-- row clears it, so an undo can never take away the ERP's own figures.
ALTER TABLE movements ADD COLUMN import_id {{INT}};
ALTER TABLE parts ADD COLUMN import_id {{INT}};
ALTER TABLE customers ADD COLUMN import_id {{INT}};
ALTER TABLE suppliers ADD COLUMN import_id {{INT}};
ALTER TABLE stock_lines ADD COLUMN import_id {{INT}};
ALTER TABLE employees ADD COLUMN import_id {{INT}};
ALTER TABLE attendance ADD COLUMN import_id {{INT}};
CREATE INDEX IF NOT EXISTS ix_mv_import ON movements (import_id);

-- The full moment a stock snapshot was taken (as_of holds only its day), so
-- an older snapshot arriving late can never overwrite a newer one.
ALTER TABLE stock_lines ADD COLUMN snapshot_at TEXT;

-- Where an attendance day came from. Wisdom's own register never
-- overwrites a day recorded in this app by a check-in or by HR.
ALTER TABLE attendance ADD COLUMN source TEXT;

-- Staging. The old unique key (connector, kind, external_id, period) let a
-- row be staged once ever, which is the opposite of a staging area: the
-- same line is staged again every time it is re-sent. Nothing wrote the
-- table before this block, so the index goes and a per-run one replaces it.
DROP INDEX IF EXISTS ux_staged_idem;
ALTER TABLE staged_rows ADD COLUMN row_no {{INT}};
ALTER TABLE staged_rows ADD COLUMN state TEXT;
ALTER TABLE staged_rows ADD COLUMN reason TEXT;
ALTER TABLE staged_rows ADD COLUMN company_code TEXT;
ALTER TABLE staged_rows ADD COLUMN location_code TEXT;
ALTER TABLE staged_rows ADD COLUMN received_at {{INT}};
ALTER TABLE staged_rows ADD COLUMN import_id {{INT}};
-- What the row it replaced held, so an undo can put it back.
ALTER TABLE staged_rows ADD COLUMN prior TEXT;
ALTER TABLE staged_rows ADD COLUMN target TEXT;
CREATE INDEX IF NOT EXISTS ix_staged_state ON staged_rows (state, connector, kind);
CREATE INDEX IF NOT EXISTS ix_staged_import ON staged_rows (import_id);
CREATE INDEX IF NOT EXISTS ix_staged_received ON staged_rows (received_at);

-- One row per batch the reader sends. A batch id seen before returns the
-- answer it got the first time; nothing is published twice.
CREATE TABLE IF NOT EXISTS ingest_batches (
  id {{PK}},
  connector TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  received_at {{INT}} NOT NULL,
  sent_at TEXT,
  state TEXT NOT NULL,             -- running | done | failed
  run_id {{INT}},
  result TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ingest_batches ON ingest_batches (connector, batch_id);

-- The reader's watermark per kind: where it got to, as it reports it, and
-- only ever moved on by a batch that published.
CREATE TABLE IF NOT EXISTS connector_cursors (
  id {{PK}},
  connector TEXT NOT NULL,
  kind TEXT NOT NULL,
  watermark TEXT,
  last_batch_id TEXT,
  last_success_at {{INT}},
  last_rows {{INT}},
  updated_at {{INT}}
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_connector_cursors ON connector_cursors (connector, kind);

-- When each store last had rows of each kind published, for freshness.
CREATE TABLE IF NOT EXISTS ingest_store_sync (
  id {{PK}},
  connector TEXT NOT NULL,
  kind TEXT NOT NULL,
  location_code TEXT NOT NULL,
  last_at {{INT}} NOT NULL,
  last_rows {{INT}},
  last_date TEXT                   -- the latest business date those rows carried
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ingest_store_sync ON ingest_store_sync (connector, kind, location_code);

-- A run per batch, with what happened to its rows and how long it took.
ALTER TABLE connector_runs ADD COLUMN batch_id TEXT;
ALTER TABLE connector_runs ADD COLUMN rows_published {{INT}};
ALTER TABLE connector_runs ADD COLUMN rows_unchanged {{INT}};
ALTER TABLE connector_runs ADD COLUMN rows_quarantined {{INT}};
ALTER TABLE connector_runs ADD COLUMN duration_ms {{INT}};
ALTER TABLE connector_runs ADD COLUMN import_id {{INT}};

-- ===== stream B: HR records and Wi-Fi check-in =====
--
-- A job title in the person's own words, beside the fixed role the rest of
-- the product groups by ("Senior counter salesman" is a salesman).
ALTER TABLE employees ADD COLUMN job_title TEXT;

-- A counter bumped by every check-in and check-out. Two taps that arrive at
-- once both read the same value; only the first may move it, so only one of
-- them writes an event. A conditional UPDATE is atomic on both engines,
-- which a read followed by an insert is not.
ALTER TABLE employees ADD COLUMN clock_seq {{INT}};

-- HR's review of a check-in nobody could place, or one placed only by the
-- phone's own report of where it is: pending, accepted or rejected. A
-- rejected or voided event stays on file and stops counting toward hours.
ALTER TABLE clock_events ADD COLUMN review_status TEXT;
ALTER TABLE clock_events ADD COLUMN reviewed_by TEXT;
ALTER TABLE clock_events ADD COLUMN reviewed_at {{INT}};
ALTER TABLE clock_events ADD COLUMN review_note TEXT;
ALTER TABLE clock_events ADD COLUMN voided_at {{INT}};
ALTER TABLE clock_events ADD COLUMN voided_by TEXT;
ALTER TABLE clock_events ADD COLUMN void_reason TEXT;
CREATE INDEX IF NOT EXISTS ix_clock_review ON clock_events (review_status);

-- One active sign-in per employee. Where two active sign-ins already point
-- at the same employee, the newer one is unlinked first (it keeps working
-- as a sign-in, it just stops being that employee), so the index can be
-- built on a database that broke the rule before it existed. A partial
-- unique index reads the same on SQLite and Postgres.
UPDATE users SET employee_code = NULL
 WHERE employee_code IS NOT NULL AND active = 1
   AND id <> (SELECT MIN(u2.id) FROM users u2 WHERE u2.employee_code = users.employee_code AND u2.active = 1);
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_employee_active ON users (employee_code)
  WHERE employee_code IS NOT NULL AND active = 1;

-- ===== stream C: reliability, security and the maintenance console =====

-- A 500 that says only "route and message" cannot be traced back to the
-- person who hit it. Who, which request (the id the person can quote), the
-- stack (server side only, truncated) and where it came from: the data
-- route, a page render, or a scheduled job.
ALTER TABLE errors ADD COLUMN user_id {{INT}};
ALTER TABLE errors ADD COLUMN request_id TEXT;
ALTER TABLE errors ADD COLUMN stack TEXT;
ALTER TABLE errors ADD COLUMN digest TEXT;
ALTER TABLE errors ADD COLUMN source TEXT;

-- An idempotency key is now reserved before the write runs: 'pending'
-- while it runs, 'done' with the stored answer after. The key itself is a
-- hash of user, route and the client's key, so one person's key can never
-- replay another person's answer or another route's.
ALTER TABLE idempotency ADD COLUMN state TEXT;
ALTER TABLE idempotency ADD COLUMN user_id {{INT}};
CREATE INDEX IF NOT EXISTS ix_idempotency_at ON idempotency (at);

-- The network a session was opened from, for the console's session list.
ALTER TABLE sessions ADD COLUMN ip TEXT;
CREATE INDEX IF NOT EXISTS ix_sessions_expires ON sessions (expires_at);

-- The last 30-second step a two-step code was accepted for. A code is good
-- for its window once, so one read over a shoulder cannot be replayed.
ALTER TABLE users ADD COLUMN last_totp_step {{INT}};

-- What a scheduled job did on its last run, in a sentence.
ALTER TABLE jobs ADD COLUMN detail TEXT;

-- Failed sign-ins per network address, in a sliding window. Account lockout
-- alone let anyone try one password against every account.
CREATE TABLE IF NOT EXISTS auth_throttle (
  key TEXT PRIMARY KEY,
  window_start {{INT}} NOT NULL,
  failures {{INT}} NOT NULL DEFAULT 0
);

-- Things a job has already done once and must not do again, such as a visa
-- reminder for one person at one threshold.
CREATE TABLE IF NOT EXISTS job_marks (
  key TEXT PRIMARY KEY,
  at {{INT}} NOT NULL
);

-- ===== stream H: messaging (app notifications, WhatsApp, SMS) and one-time codes =====

-- A browser or installed app that has said yes to notifications. The
-- endpoint is the push service's address for that one device; p256dh and
-- auth are the keys its payloads are encrypted to (server/webpush.ts).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device TEXT,
  created_at {{INT}} NOT NULL,
  last_ok_at {{INT}},
  failures {{INT}} NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_push_subscriptions_user ON push_subscriptions (user_id);

-- Every message we tried to send, and how it went. The number is masked
-- and a one-time code is never written here, except as `preview` while
-- test mode is on (then nothing went out, and the administrator reads the
-- code in /admin instead).
CREATE TABLE IF NOT EXISTS message_log (
  id {{PK}},
  at {{INT}} NOT NULL,
  user_id {{INT}},
  channel TEXT NOT NULL,
  provider TEXT,
  purpose TEXT NOT NULL,
  to_masked TEXT,
  status TEXT NOT NULL,
  error TEXT,
  provider_ref TEXT,
  preview TEXT
);
CREATE INDEX IF NOT EXISTS ix_message_log_at ON message_log (at);

-- One-time codes. Only an HMAC of the code is kept, bound to the person,
-- the purpose and the target (a phone number being confirmed, say).
CREATE TABLE IF NOT EXISTS otp_codes (
  id {{PK}},
  user_id {{INT}} NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  target TEXT,
  channel TEXT,
  created_at {{INT}} NOT NULL,
  expires_at {{INT}} NOT NULL,
  attempts {{INT}} NOT NULL DEFAULT 0,
  used_at {{INT}}
);
CREATE INDEX IF NOT EXISTS ix_otp_codes_user ON otp_codes (user_id, purpose, created_at);

-- When a notification was sent to the person's devices. Null: not yet.
ALTER TABLE notifications ADD COLUMN pushed_at {{INT}};
CREATE INDEX IF NOT EXISTS ix_notifications_push ON notifications (pushed_at, at);
-- ===== stream H: usernames and phone numbers =====

-- People sign in with a username, not an email address: email does not
-- reach most of the group's staff. Every sign-in also carries a phone number
-- (E.164, like +971501234567), which sign-in codes will be sent to. Email
-- stays, but is optional; making the column nullable on a database that
-- already has it is done in TypeScript at boot (server/identity.ts), because
-- SQLite cannot drop a NOT NULL in place.
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN phone TEXT;
ALTER TABLE users ADD COLUMN phone_verified_at {{INT}};
-- Set when an administrator typed a temporary password: the person chooses
-- their own before they can do anything else.
ALTER TABLE users ADD COLUMN must_change_password {{INT}} NOT NULL DEFAULT 0;
-- A username is one person's whatever the letter case. An expression index
-- and a partial index read the same on SQLite and Postgres.
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_phone ON users (phone) WHERE phone IS NOT NULL;

-- ===== leave year =====
-- Annual leave carried in from the last leave year, and the day the current
-- one began (the person's work anniversary). The yearly reset moves both.
ALTER TABLE employees ADD COLUMN leave_days_carried {{NUM}};
ALTER TABLE employees ADD COLUMN leave_year_from TEXT;

-- ===== schema version =====
-- Which version of this file the database was last brought up to: the
-- number of statements in it (the file only ever grows) and a fingerprint of
-- its text. server/db.ts migrate() writes it; /admin → Maintenance → Health
-- warns when the database is ahead of the code, or when the file changed
-- without a new statement (a column written into an existing table's
-- definition never reaches a database that already has that table).
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at {{INT}} NOT NULL
);

-- ===== email: the outgoing queue =====
-- Every email waits here and server/mailer.ts sends it (job email.queue),
-- retrying on the backoff in Settings → Email. `dedupe` keeps a digest or a
-- scorecard from being queued twice for the same person and period.
CREATE TABLE IF NOT EXISTS email_outbox (
  id {{PK}},
  kind TEXT NOT NULL,
  dedupe TEXT UNIQUE,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT,
  created_at {{INT}} NOT NULL,
  next_at {{INT}} NOT NULL,
  tries {{INT}} NOT NULL DEFAULT 0,
  sent_at {{INT}},
  failed_at {{INT}},
  error TEXT,
  provider_ref TEXT
);
CREATE INDEX IF NOT EXISTS ix_email_outbox_due ON email_outbox (sent_at, failed_at, next_at);

-- ===== mail: a mailbox for each person =====
-- Each person may have one address on the company's mail domain. Mail to it
-- arrives through Resend's receiving webhook (server/mailbox.ts) and is kept
-- here, attachments included; replies leave through Resend from the same
-- address. A message to an address nobody has is kept with mailbox_id NULL.
CREATE TABLE IF NOT EXISTS mail_boxes (
  id {{PK}},
  user_id {{INT}} NOT NULL UNIQUE,
  address TEXT NOT NULL UNIQUE,
  active {{INT}} NOT NULL DEFAULT 1,
  created_at {{INT}} NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_messages (
  id {{PK}},
  mailbox_id {{INT}},
  direction TEXT NOT NULL,
  provider_id TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  refs TEXT,
  from_addr TEXT NOT NULL,
  from_name TEXT,
  to_addrs TEXT NOT NULL,
  cc_addrs TEXT,
  subject TEXT NOT NULL,
  body_text TEXT,
  body_html TEXT,
  at {{INT}} NOT NULL,
  read_at {{INT}},
  folder TEXT NOT NULL DEFAULT 'inbox',
  auth TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mail_messages_in ON mail_messages (provider_id, mailbox_id);
CREATE INDEX IF NOT EXISTS ix_mail_messages_box ON mail_messages (mailbox_id, folder, at);
CREATE TABLE IF NOT EXISTS mail_attachments (
  id {{PK}},
  message_id {{INT}} NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT,
  size {{INT}} NOT NULL,
  data TEXT
);
CREATE INDEX IF NOT EXISTS ix_mail_attachments_msg ON mail_attachments (message_id);

-- ===== training videos =====
-- A link to the recorded video for each training topic (lib/domain/training.ts),
-- saved on the Training page by someone with settings.manage.
CREATE TABLE IF NOT EXISTS training_videos (
  key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  updated_at {{INT}} NOT NULL,
  updated_by {{INT}}
);

-- ===== reconciliation: the ERP's own totals =====
-- What Wisdom (or a person reading a Wisdom report) says a shop sold in a
-- month, kept beside what we hold so the difference can be seen. The reader
-- sends these after each sales run (POST ingest/control).
CREATE TABLE IF NOT EXISTS ingest_control (
  id {{PK}},
  kind TEXT NOT NULL,
  location_code TEXT NOT NULL,
  month TEXT NOT NULL,
  lines {{INT}},
  qty {{NUM}},
  net_value {{NUM}},
  received_at {{INT}} NOT NULL,
  by_name TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ingest_control ON ingest_control (kind, location_code, month);

-- ===== HR: the employee file =====
-- Every dated paper a UAE employer must not let lapse: passport, Emirates ID,
-- residence visa, labour card, medical insurance, contract, probation. One
-- row per paper, with a scan of it when HR has one (kept as base64, 5 MB).
CREATE TABLE IF NOT EXISTS employee_documents (
  id {{PK}},
  employee_code TEXT NOT NULL,
  kind TEXT NOT NULL,
  number TEXT,
  issued_on TEXT,
  expires_on TEXT,
  note TEXT,
  file_name TEXT,
  file_data TEXT,
  updated_at {{INT}} NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS ix_employee_documents ON employee_documents (employee_code, kind);
CREATE INDEX IF NOT EXISTS ix_employee_documents_exp ON employee_documents (expires_on);

-- Days nobody is expected in: not counted as absence, and not working days.
CREATE TABLE IF NOT EXISTS public_holidays (
  date TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

-- A person's own weekly day off and shift start, where they differ from the
-- company's (Settings → People and check-in).
ALTER TABLE employees ADD COLUMN weekly_off TEXT;
ALTER TABLE employees ADD COLUMN shift_start TEXT;

-- The line manager's word on a leave request, before HR decides.
ALTER TABLE leave_requests ADD COLUMN manager_decision TEXT;
ALTER TABLE leave_requests ADD COLUMN manager_by TEXT;
ALTER TABLE leave_requests ADD COLUMN manager_on TEXT;
ALTER TABLE leave_requests ADD COLUMN manager_note TEXT;

-- ===== HR: warnings and joining / leaving checklists =====
-- A warning is never deleted: one given in error is withdrawn and stays visible.
CREATE TABLE IF NOT EXISTS employee_warnings (
  id {{PK}},
  employee_code TEXT NOT NULL,
  kind TEXT NOT NULL,
  date TEXT NOT NULL,
  reason TEXT NOT NULL,
  expected TEXT NOT NULL,
  issued_by TEXT,
  issued_at {{INT}} NOT NULL,
  ack_by TEXT,
  ack_at {{INT}},
  withdrawn_by TEXT,
  withdrawn_at {{INT}},
  withdrawn_reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_employee_warnings ON employee_warnings (employee_code, date);

-- One row per ticked item. The items themselves are the two Settings lists.
CREATE TABLE IF NOT EXISTS employee_checklist (
  id {{PK}},
  employee_code TEXT NOT NULL,
  list TEXT NOT NULL,
  item TEXT NOT NULL,
  done_by TEXT,
  done_at {{INT}} NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_employee_checklist ON employee_checklist (employee_code, list, item);
