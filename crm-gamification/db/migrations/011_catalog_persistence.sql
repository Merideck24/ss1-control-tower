-- Persistencia del catálogo de gamificación que antes vivía solo en memoria (se perdía al reiniciar con PostgreSQL):
--   gamification_definitions: 'minigame' (ruleta/caja, ya admitido), 'prediction' (ya admitido), 'store_item' (nuevo),
--                             'market_policy' (política por marca y mercado: los cambios aprobados sobreviven al reinicio)
--   gamification_progress:    'minigame_seed' (historial de semillas por ruleta; la vigente es secreta),
--                             'prediction_pick' (elección del jugador), 'store_redemption' (canje: tope por jugador),
--                             'points_proposal' (migración de puntos propuesta, C-2)
ALTER TABLE gamification_definitions DROP CONSTRAINT IF EXISTS gamification_definitions_kind_check;
ALTER TABLE gamification_definitions ADD CONSTRAINT gamification_definitions_kind_check
  CHECK (kind IN ('mission','tournament','minigame','prediction','challenge','gift','contest','store_item','market_policy'));
ALTER TABLE gamification_progress DROP CONSTRAINT IF EXISTS gamification_progress_kind_check;
ALTER TABLE gamification_progress ADD CONSTRAINT gamification_progress_kind_check
  CHECK (kind IN ('mission','tournament','minigame','prediction','challenge','achievements','share_link','share_metrics',
                  'gift','tournament_entry','contest_entry','tournament_result','contest_result','leaderboard_pref','challenge_exposure',
                  'medals','pass_claim','challenge_unlock','minigame_seed','prediction_pick','store_redemption','points_proposal'));
