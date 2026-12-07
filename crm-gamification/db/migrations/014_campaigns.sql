-- Campañas guiadas (borrador reanudable: objetivo, audiencia, canal, mensaje, calendario y medición): se guardan como
-- definiciones y viajan entre réplicas con la versión del catálogo (catalog_versions, migración 012).
ALTER TABLE gamification_definitions DROP CONSTRAINT IF EXISTS gamification_definitions_kind_check;
ALTER TABLE gamification_definitions ADD CONSTRAINT gamification_definitions_kind_check
  CHECK (kind IN ('mission','tournament','minigame','prediction','challenge','gift','contest','store_item','market_policy','followup','campaign'));
