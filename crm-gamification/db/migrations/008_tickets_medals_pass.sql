-- Boletos de participación (libro propio, append-only, único por referencia), álbum de medallas y niveles
-- reclamados del pase de temporada.
CREATE TABLE IF NOT EXISTS ticket_ledger (
  id        bigserial PRIMARY KEY,
  tenant_id text NOT NULL,
  player_id text NOT NULL,
  amount    int  NOT NULL CHECK (amount <> 0),
  reason    text NOT NULL,
  ref       text NOT NULL,
  at        timestamptz NOT NULL,
  UNIQUE (tenant_id, ref)
);
CREATE INDEX IF NOT EXISTS ticket_ledger_seq ON ticket_ledger (tenant_id, id);
ALTER TABLE ticket_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_ledger FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ticket_ledger' AND policyname = 'tenant_isolation') THEN
    CREATE POLICY tenant_isolation ON ticket_ledger USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
  END IF;
END $$;
GRANT SELECT, INSERT ON ticket_ledger TO crm_app;
GRANT USAGE, SELECT ON SEQUENCE ticket_ledger_id_seq TO crm_app;

--   gamification_progress: 'medals' (id = 'album', estado del jugador), 'pass_claim' (id = temporada)
ALTER TABLE gamification_progress DROP CONSTRAINT IF EXISTS gamification_progress_kind_check;
ALTER TABLE gamification_progress ADD CONSTRAINT gamification_progress_kind_check
  CHECK (kind IN ('mission','tournament','minigame','prediction','challenge','achievements','share_link','share_metrics',
                  'gift','tournament_entry','contest_entry','tournament_result','contest_result','leaderboard_pref','challenge_exposure',
                  'medals','pass_claim'));
