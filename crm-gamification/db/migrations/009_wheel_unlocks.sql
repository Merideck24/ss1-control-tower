-- Ruleta de premios: giros persistidos (los topes diarios sobreviven al reinicio) y retos secretos desbloqueados.
--   gamification_progress: 'minigame' (id = ruleta:solicitud, player_id = jugador; ya admitido desde 001),
--                          'challenge_unlock' (id = reto, player_id = jugador)
ALTER TABLE gamification_progress DROP CONSTRAINT IF EXISTS gamification_progress_kind_check;
ALTER TABLE gamification_progress ADD CONSTRAINT gamification_progress_kind_check
  CHECK (kind IN ('mission','tournament','minigame','prediction','challenge','achievements','share_link','share_metrics',
                  'gift','tournament_entry','contest_entry','tournament_result','contest_result','leaderboard_pref','challenge_exposure',
                  'medals','pass_claim','challenge_unlock'));
