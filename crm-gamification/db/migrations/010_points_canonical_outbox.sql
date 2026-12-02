-- Control Tower 360°
--   C-2: libro de puntos de fidelidad canjeables (append-only, único por referencia, separado del XP).
--   Fase 1b: flujo de eventos canónicos persistido y outbox para publicarlo en el bus (entrega al menos una vez).

CREATE TABLE IF NOT EXISTS points_ledger (
  id        bigserial PRIMARY KEY,
  tenant_id text NOT NULL,
  player_id text NOT NULL,
  amount    int  NOT NULL CHECK (amount <> 0),
  reason    text NOT NULL,
  ref       text NOT NULL,
  at        timestamptz NOT NULL,
  UNIQUE (tenant_id, ref)
);
CREATE INDEX IF NOT EXISTS points_ledger_seq ON points_ledger (tenant_id, id);

CREATE TABLE IF NOT EXISTS canonical_events (
  seq            bigserial PRIMARY KEY,
  tenant_id      text NOT NULL,
  event_id       text NOT NULL,
  event_type     text NOT NULL,
  brand_id       text,
  customer_id    text,
  ts             timestamptz NOT NULL,
  source         text NOT NULL,
  correlation_id text NOT NULL,
  schema_version int  NOT NULL DEFAULT 1,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, event_id)
);
CREATE INDEX IF NOT EXISTS canonical_events_type ON canonical_events (tenant_id, event_type, ts);
CREATE INDEX IF NOT EXISTS canonical_events_customer ON canonical_events (tenant_id, customer_id, ts);

CREATE TABLE IF NOT EXISTS canonical_outbox (
  id              bigserial PRIMARY KEY,
  tenant_id       text NOT NULL,
  event_id        text NOT NULL,
  topic           text NOT NULL,
  partition_key   text,
  attempts        int  NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  last_error      text,
  UNIQUE (tenant_id, event_id)
);
CREATE INDEX IF NOT EXISTS canonical_outbox_pending ON canonical_outbox (next_attempt_at) WHERE published_at IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['points_ledger', 'canonical_events', 'canonical_outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))', t);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT ON points_ledger TO crm_app;
GRANT USAGE, SELECT ON SEQUENCE points_ledger_id_seq TO crm_app;
GRANT SELECT, INSERT ON canonical_events TO crm_app;
GRANT USAGE, SELECT ON SEQUENCE canonical_events_seq_seq TO crm_app;
GRANT SELECT, INSERT, UPDATE ON canonical_outbox TO crm_app;
GRANT USAGE, SELECT ON SEQUENCE canonical_outbox_id_seq TO crm_app;
