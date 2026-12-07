-- Consistencia entre réplicas (QA del 3 de diciembre, pendientes 1 y 2):
--   store_stock         stock autoritativo por artículo (nunca negativo): el canje lo reserva en la misma transacción
--   points_balances     saldo de puntos de fidelidad (nunca negativo), como coin_balances
--   redemption_requests un canje por solicitud en todo el tenant (idempotente entre réplicas) y tope por jugador
--   catalog_versions    versión del catálogo por tenant: cada réplica recarga ruletas, tienda, predicciones y políticas cuando cambia
--   persistence_failures asientos que la base rechazó al escribir por lotes (antes se perdían en silencio)
CREATE TABLE IF NOT EXISTS store_stock (
  tenant_id text NOT NULL,
  item_id   text NOT NULL,
  stock     int  NOT NULL CHECK (stock >= 0),
  PRIMARY KEY (tenant_id, item_id)
);
CREATE TABLE IF NOT EXISTS points_balances (
  tenant_id text NOT NULL,
  player_id text NOT NULL,
  balance   int  NOT NULL CHECK (balance >= 0),
  PRIMARY KEY (tenant_id, player_id)
);
-- saldo inicial desde el libro existente
INSERT INTO points_balances (tenant_id, player_id, balance)
  SELECT tenant_id, player_id, GREATEST(0, SUM(amount)) FROM points_ledger GROUP BY tenant_id, player_id
  ON CONFLICT (tenant_id, player_id) DO NOTHING;
CREATE TABLE IF NOT EXISTS redemption_requests (
  tenant_id  text NOT NULL,
  request_id text NOT NULL,
  player_id  text NOT NULL,
  item_id    text NOT NULL,
  currency   text NOT NULL CHECK (currency IN ('coins','points')),
  price      int  NOT NULL CHECK (price > 0),
  status     text NOT NULL CHECK (status IN ('reserved','fulfilled','refunded')),
  at         timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, request_id)
);
CREATE INDEX IF NOT EXISTS redemption_requests_player ON redemption_requests (tenant_id, player_id, item_id);
CREATE TABLE IF NOT EXISTS catalog_versions (
  tenant_id text PRIMARY KEY,
  version   bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS persistence_failures (
  id        bigserial PRIMARY KEY,
  tenant_id text NOT NULL,
  kind      text NOT NULL,
  ref       text NOT NULL,
  error     text NOT NULL,
  payload   jsonb NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_stock', 'points_balances', 'redemption_requests', 'catalog_versions', 'persistence_failures'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))', t);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON store_stock, points_balances, redemption_requests, catalog_versions TO crm_app;
GRANT SELECT, INSERT ON persistence_failures TO crm_app;
GRANT USAGE, SELECT ON SEQUENCE persistence_failures_id_seq TO crm_app;
