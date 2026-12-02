# SS1 Control Tower 360° · Plan incremental y backlog

**1 de diciembre de 2026 · rama `feature/control-tower-360`.** Cada fase se cierra con:
- pruebas en verde (unitarias, PostgreSQL, navegador en la demo y en el servidor real);
- documentación actualizada;
- revisión de lo pendiente.

**Regla:** se suma y no se remueve. Los cambios de comportamiento pasan por [CONFLICTOS.md](CONFLICTOS.md).

## Fases

| Fase | Alcance | Estado | Criterio de aceptación | Riesgos |
|---|---|---|---|---|
| **0** · Auditoría y arquitectura | AS-IS, TO-BE, conflictos, plan | **Hecha** | Documentos en `docs/360/`; repositorios revisados | El repo `Merideck/ss1-control-tower` no es legible desde esta sesión |
| **1** · Perfil unificado, identidad y motor de eventos | 26 eventos canónicos, 5 tipos de entrada nuevos, Player DNA, AsyncAPI con prueba de deriva | **Hecha la primera parte** (esta entrega) | Cada evento canónico tiene origen; sobre completo; idempotencia; sin datos personales; Player DNA con acceso por sección | Fuentes reales de login y soporte dependen de SS1 |
| 1b | Persistir el flujo canónico (`canonical_events` + *outbox*), adaptador Kafka o NATS, OpenTelemetry | **Hecha** (2 de diciembre): tablas, relé y adaptador NATS. Pendiente: OpenTelemetry (Fase 2) y Kafka si SS1 lo elige | El flujo sobrevive al reinicio y llega al bus real al menos una vez | Elección del bus con SS1 |
| **2** · Control Tower, Journey Tracker y analítica | 20 áreas con filtros globales y *drill-down*; etapas Discovery y Support (C-7); catálogo de métricas; incidentes; mapa de operaciones; reloj inyectable (A-4) | Pendiente | Cada métrica con fórmula, fuente y responsable; cada tablero llega al registro | Tamaño de `index.html` (A-6) |
| **3** · CRM, Automation Studio y políticas | Acciones proactivas como disparadores de recorridos; tabla `decisions`; reversión de versión; tope de incentivos por mercado (C-4) | Pendiente | Toda acción con impacto económico queda como decisión con regla, versión y aprobador | — |
| **4** · Gamificación 360° | Retos grupales, colecciones generales, personalización con IA supervisada, métricas de torneo sin apuestas (C-6) | Pendiente (16 de 20 módulos ya existen) | Cada módulo con administración, API, interfaz, permisos, métricas y pruebas | — |
| **5** · Fidelización, recompensas y VIP | Escalera de reconocimiento (C-1), libro de puntos separado (C-2), vencimientos, recompensas de socios | **En curso:** C-1 y C-2 hechos (2 de diciembre). Faltan vencimientos de puntos y recompensas de socios | Ningún nivel ni beneficio depende de lo apostado | Migración de saldos existentes |
| **6** · Competencias, social y Experience Center | Torneos por equipos, calendario, apelaciones; Social Club opcional; secciones del Experience Center | Pendiente | Lo social se puede desactivar; sin presión ni falsas urgencias | Moderación de contenido social |
| **7** · IA y analítica avanzada | Registro de modelo, versión y aprobación por recomendación; análisis de comentarios; D90 | Pendiente | Ninguna recomendación sensible se ejecuta sin aprobación | — |
| **8** · Omnicanal, seguridad y preparación empresarial | Telegram y retail, PAM y CRM externos, MFA, retención de datos, pruebas de carga y seguridad, *feature flags*, respaldo | Pendiente | Lista de cumplimiento completa | Dependencias de SS1 |

## Backlog priorizado (siguiente)

1. ~~Decidir C-1 a C-8~~ y ~~Fase 1b~~: hechos el 2 de diciembre (360-F1b).
2. Vencimiento de puntos de fidelidad y recompensas de socios (Fase 5).
3. Reloj inyectable en el servidor (A-4) y estabilizar las pruebas de navegador bajo carga (A-5).
4. Acciones proactivas → recorridos (Fase 3, ya identificado en la evaluación integral).
5. Reorganizar el Control Tower en áreas con filtros globales (Fase 2).

## Entregables del prompt (§25): dónde están

| # | Entregable | Dónde |
|---|---|---|
| 1 | Existing Project Assessment | [AUDITORIA_AS_IS.md](AUDITORIA_AS_IS.md) |
| 2 | Target Architecture | [ARQUITECTURA_TO_BE.md](ARQUITECTURA_TO_BE.md) |
| 3–4 | PRD y diseño técnico | `docs/PLAN.md`, `docs/ARCHITECTURE.md`, `docs/GAMIFICACION.md`, `docs/RUTA_DEL_JUGADOR.md` |
| 5 | Modelo de datos | `docs/DATABASE.md`, `db/migrations/`, §3 del TO-BE |
| 6 | Event Catalog | `contracts/events.asyncapi.yaml` y `GET /api/events/catalog` |
| 7 | API | `contracts/openapi.json`, `docs/API.md` |
| 8 | Sistema de diseño | Tokens SS1 en el centro de juego; backoffice pendiente (C-8) |
| 9–11 | Aplicación, migraciones, pruebas | `crm-gamification/` (249 unitarias, 18 de navegador en la demo y las de servidor) |
| 12–13 | Despliegue y monitoreo | `README.md`, Control Tower (latencia, colas, flujo canónico) |
| 14 | Matriz de seguridad y cumplimiento | `docs/GAMIFICACION.md` §3, `docs/QA_REPORT.md`; matriz completa: Fase 8 |
| 15–16 | Roadmap y backlog | Este documento |
| 17 | README | `README.md` |
| 18 | Demo con datos sintéticos | GitHub Pages (todo sintético, marcado DEMO) |
| 19 | Release Notes | [RELEASE_NOTES.md](RELEASE_NOTES.md) |
| 20 | Acceptance Criteria Report | `docs/EVALUACION_INTEGRAL.md` + criterios por fase en este documento |
