# SS1 Control Tower 360° · Arquitectura objetivo (TO-BE)

**Fase 0 · 1 de diciembre de 2026.** La arquitectura objetivo se construye **sobre** el sistema actual, que es el punto de partida y se conserva completo. El estado actual está en [AUDITORIA_AS_IS.md](AUDITORIA_AS_IS.md).

## 1. Flujo lógico y dónde vive cada capa

```mermaid
flowchart LR
  X[Experiencia omnicanal<br/>backoffice · centro de juego · admin SS1 · Telegram · retail] --> G[API<br/>catálogo único · OpenAPI · llaves de servicio]
  G --> B[Bus de eventos<br/>EventBus: memoria → Kafka/NATS]
  B --> CI[Customer Intelligence<br/>perfil 360 · Player DNA · RFM · personas]
  CI --> D[Decisión<br/>ruta · NBA · recorridos]
  D --> P[Política y elegibilidad<br/>policy · safeguards · riesgo]
  P --> O[Orquestación<br/>runtime de recorridos · tareas proactivas]
  O --> E[Ejecución<br/>canales · bonos · libros · gamificación]
  E --> M[Analítica<br/>impacto · rendimiento · flujo canónico]
  M --> A[Auditoría<br/>cadena de hashes · decisiones]
  P -. protección prevalece .-> E
```

| Capa del prompt | Componente actual | Qué se agrega |
|---|---|---|
| Omnichannel Experience | `public/index.html` (backoffice y teléfono), `integrations/ss1-admin` (Vue) | Experience Center con secciones del prompt; Telegram y retail como canales |
| API Gateway | `src/api/router.ts` + `catalog.ts` (147 operaciones), llaves de servicio con límite de tasa | Versionado `/api/v1` para todo; MFA vía proveedor de identidad de SS1 |
| Event Bus | `InMemoryBus` (`EventBus`), webhooks salientes | **Hecho:** flujo canónico `crm.events.canonical.<tenant>`, persistido con *outbox* (migración 010) y adaptador NATS (`CRM_BUS_URL`). Pendiente: Kafka si SS1 lo elige |
| Customer Intelligence | `profile/`, `analytics/` | **Hecho:** Player DNA. Pendiente: VIP separado (C-1), soporte real |
| Decision Engine | `gamification/route.ts`, `analytics/nba.ts`, `journeys/` | Decisiones registradas como entidad propia |
| Policy & Eligibility | `policy/policyEngine.ts`, `gamification/safeguards.ts`, `risk/` | Reglas por jurisdicción configurables por operador |
| Action Orchestrator | `journeys/runtime.ts`, `route.ts` (tareas) | Acciones proactivas → recorridos (eventos internos como disparadores) |
| Execution | `channels/`, `rewards/`, libros, servicios de gamificación | — |
| Analytics | `analytics/`, impacto, métricas | Catálogo de métricas (fórmula, fuente, granularidad, responsable) |
| Audit | `audit/audit.ts` (cadena de hashes por escritor) | Vista de decisiones por regla y versión (Player DNA ya la muestra por jugador) |

## 2. Decisiones de arquitectura (ADR)

| ADR | Decisión | Motivo |
|---|---|---|
| ADR-360-01 | Se mantiene Node 22 + TypeScript + PostgreSQL. No se imponen tecnologías nuevas en esta fase | Funciona, tiene pruebas y CI. El prompt pide usar el stack existente cuando sea adecuado |
| ADR-360-02 | **Regla aditiva:** ninguna funcionalidad operativa se elimina. Los cambios de comportamiento que pide el prompt se proponen en CONFLICTOS.md y se aplican con decisión explícita | Pedido del usuario: «sumar, no remover» |
| ADR-360-03 | El flujo canónico es una **proyección** de los eventos de entrada, la auditoría y los libros. No sustituye la ingesta ni la auditoría | Compatibilidad con SS1 (los nombres de entrada no cambian) y sin doble fuente de verdad |
| ADR-360-04 | El bus real (Kafka o NATS) entra detrás de `EventBus`, con *outbox* en PostgreSQL | Los módulos no cambian; la entrega al menos una vez se garantiza en la base |
| ADR-360-05 | Player DNA compone servicios existentes y aplica acceso por **sección**: protección (`rg.monitor`), finanzas (`analytics.read`), auditoría (`audit.read`) | Mínimo privilegio. Los indicadores de protección y financieros nunca alimentan lo comercial |
| ADR-360-06 | Los saldos se mantienen separados: XP, monedas, boletos, medallas y dinero real (este último solo en el PAM). Sin conversiones salvo reglas autorizadas | §10 del prompt. Hoy XP y «puntos» comparten libro (C-2) |
| ADR-360-07 | Datos personales: el flujo canónico filtra campos personales en un solo punto (`scrub`) | Protección de datos por diseño, no por disciplina de cada emisor |

## 3. Modelo de datos: estado y brechas

| Entidad del prompt | Hoy | Plan |
|---|---|---|
| Tenant, Brand, Customer, CustomerProfile, Consent, ProtectionStatus | `events`, `player_profiles`, políticas, `rg_cases` | — |
| Journey, JourneyStep, Automation, Rule | `journey_versions`, `journey_instances` | — |
| Event | `events` (entrada) + `canonical_events` y `canonical_outbox` (migración 010) | — |
| Decision, Action | En recibos, instancias y auditoría | Tabla `decisions` (qué, regla, versión, quién autorizó, resultado) (Fase 3) |
| Mission, Challenge, Tournament, TournamentEntry, Leaderboard, Achievement, Badge, Trophy | `gamification_definitions` / `gamification_progress` por tipo | — |
| XPTransaction, LoyaltyWallet, LoyaltyTransaction | `loyalty_ledger` (XP), `points_ledger` (puntos canjeables, C-2), `coin_ledger`, `coin_balances`, `ticket_ledger` | Vencimiento de puntos |
| Reward, RewardRedemption | `reward_items`, `reward_grants`, `redemptions` | — |
| VIPTier | Nivel por apuestas (programa de fidelidad) y escalera de reconocimiento (C-1, calculada) | — |
| SocialProfile, Collection | Alias y álbum de medallas | Fase 6 |
| Campaign, Metric, Alert, Incident | Receipts, KPI, alertas | `incidents` (Fase 2) |
| AuditLog, Integration | `audit_log`, `service_keys`, `webhook_*` | — |
