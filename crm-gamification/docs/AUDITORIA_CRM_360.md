# Auditoría · SS1 CRM & Control Tower 360°

Fecha: 2026-12-07 · Alcance: `crm-gamification/` (API, dominio, UI de un solo archivo y build estático de GitHub Pages).

**Cómo leer este documento.** Cada fila dice qué hay hoy, la evidencia que lo respalda (prueba, captura o archivo) y lo que falta. Si algo no tiene evidencia, no aparece como completo. Todo lo que depende de credenciales o datos de SS1 que no tenemos figura como **Bloqueado** o **Requiere integración externa**.

Estados: **Completo** · **Parcial** · **Falta** · **Roto** · **Simulado** (funciona con datos sintéticos o adaptadores de demo) · **Optimizar** · **Requiere integración externa**.

## 1. Resultado de las pruebas en este incremento

| Suite | Resultado | Comando |
|---|---|---|
| Unitarias e integración (memoria) | 224 OK, 0 fallas, 19 omitidas sin base | `npm test` |
| Unitarias e integración con PostgreSQL 16 real | **243/243 OK** | `DATABASE_URL=postgres://… npm test` |
| E2E demo (build estático, navegador) | **17/17 OK** | `npm run build:static && npx playwright test --project=demo` |
| E2E stack (web + worker + PostgreSQL) | **19/19 OK** | `E2E_DATABASE_URL=postgres://… npx playwright test --project=stack` |
| Tipos | OK | `npm run typecheck` |
| Contraste WCAG (axe `color-contrast`) en todas las pestañas, tema oscuro y claro | 0 violaciones | barrido con axe-core por pestaña (ver §5) |
| Móvil 390 px | sin desplazamiento horizontal en Control Tower, Acciones, KPIs, Segmentos, Gamificación, Copiloto, Retos | e2e `mob.*` y barrido manual |

Al principio de este incremento el e2e demo daba **10 fallas**: desborde en móvil por la nueva barra superior, contraste de `--bad`, `--muted` y del chip DEMO en tema claro, y contraste de botones `ghost` en hover. En el e2e stack había **1 falla**: una carrera en *Fidelidad*, donde `load()` terminaba después de cambiar de pestaña. Todas quedaron corregidas (§4).

## 2. Matriz de auditoría por módulo

| # | Módulo | Funcionalidad | Estado | Evidencia | Problema / brecha | Mejora | Prioridad | Dependencias | Criterio de aceptación |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Executive Control Tower | Resumen ejecutivo con Business Health Score (7 componentes con pesos, sin datos = excluido y renormalizado, tope por alerta crítica de cumplimiento) | **Completo** (con datos sintéticos) | `src/analytics/executive.ts`, `test/executive_actions.test.ts` (score, tope, renormalización, pesos = 100), captura `screenshots/control-tower-360/1-resumen-ejecutivo.png` | El componente «Portafolio de juegos» siempre sale «Sin datos» porque no hay datos por juego | Activarlo cuando llegue el feed por juego (módulo 9) | P1 | Feed por juego de SS1 | La puntuación cambia con los datos reales y cada componente enlaza a su KPI |
| 1 | Executive Control Tower | Comparación con el periodo anterior, tendencia, objetivo, confianza y responsable por KPI | **Completo** | prueba «diccionario completo y sin ceros inventados» | — | — | — | — | Ningún KPI sin dato se muestra como 0 |
| 1 | Executive Control Tower | Vista por rol (dirección, marketing, finanzas, soporte, JR) | **Parcial** | `ROLE_FOCUS`, prueba «resumen por rol» | Faltan los roles `executive`, `finance` y `marketing`: hoy se mapean desde los 6 roles existentes | Crear los roles en el servidor y en el admin de SS1 | P2 | Identidad de SS1 | Cada rol nuevo ve solo sus componentes y KPI; la decisión es del servidor |
| 2 | CRM 360 | Perfil 360 con fuente, versión y fecha por campo, línea de tiempo y etapa del jugador | **Completo** (con datos sintéticos) | `crm01_profile_ingestion`, `e2e_player_lifecycle`, e2e `p360.spec`, `route.spec` | Datos reales del PAM | — | P0 | Credenciales PAM | Mismo perfil con datos de piloto |
| 3 | Recorridos y automatización | Constructor, simulación, aprobación separada, versión firmada, pausa | **Completo** | `constructor_lifecycle`, `journey_builder`, `journey_state`, e2e `usability_script` | — | — | — | — | — |
| 4 | Eventos e ingesta | Contratos, deduplicación, orden, latencia p95 | **Completo** / **Requiere integración externa** | `crm01_*`, `csv_brand_latency` | La latencia se mide en el proceso: no es evidencia de capacidad del backend en producción | Prueba de carga con el feed real | P1 | Feed PAM | p95 dentro del SLO con volumen de piloto |
| 5 | Omnicanal | In-app, email, push, SMS, WhatsApp y Telegram con recibos | **Simulado** | `channels_inbox`, `failure_queue` | Los adaptadores son de demo | Conectar proveedores reales | P1 | Cuentas de proveedores (gasto: requiere aprobación) | Recibos reales conciliados |
| 6 | Fidelidad | Niveles, libro append-only, widget móvil | **Completo** | `crm06_07_*`, captura `7-fidelidad-movil.png` | Había una carrera al cambiar de pestaña con la carga en curso | Corregida en este incremento | — | — | e2e stack `roles` sin errores JS |
| 7 | Gamificación | Retos, logros, regalos, torneos, clasificaciones, concursos, impacto | **Completo** (con datos sintéticos) | 9 suites `gamification_*`, e2e `gamification`, `contests`, `gifts`, `leaderboards` | — | — | — | — | — |
| 8 | Bonos y recompensas | Catálogo, presupuesto, idempotencia, conciliación, abuso | **Simulado** | `crm06_07_*`, `bonus_abuse` | El servicio de bonos es sandbox | Conectar el servicio de bonos de SS1 | P0 | API de bonos SS1 | Conciliación diaria sin diferencias |
| 9 | Inteligencia de juegos | Rendimiento por juego, RTP, volatilidad, proveedor | **Falta** / **Requiere integración externa** | `games.test` cubre solo el catálogo | No hay transacciones por juego en el contrato | Pedir el feed por juego (ya está en `SS1_SOLICITUD_FASE2.md`) | P1 | SS1 | GGR por juego cuadra con el admin de SS1 |
| 10 | Inteligencia financiera | Depósitos, retiros, GGR, NGR, costo de bonos, ROI | **Parcial** | diccionario de KPI | Hoy GGR y NGR vienen de las cohortes de adquisición, no del libro contable | Conciliar con el reporte financiero de SS1 | P1 | SS1 | Diferencia < 0,5 % contra el cierre |
| 11 | Afiliados y adquisición | CTR, CPA, costo por FTD, payback, reasignación de presupuesto | **Completo** (con datos sintéticos) / payback por KPI **Bloqueado** | `kpi_alerts_payback`, motor de oportunidades | El payback en días necesita curvas reales | — | P2 | Inversión real | — |
| 12 | Soporte | CSAT, SLA, tickets | **Falta** / **Bloqueado** | KPI `customer_satisfaction` y `support_sla` marcados como bloqueados | No hay fuente de tickets | Integrar la herramienta de soporte | P2 | Herramienta de soporte | KPI medidos con fuente |
| 13 | Centro de IA | Copiloto con herramientas tipadas, sin envío ni publicación | **Completo** / la llamada al LLM **Requiere integración externa** | `copilot.test`, e2e `formtest` | — | — | — | Clave de API (no va en el repo) | — |
| 14 | Juego responsable y cumplimiento | Políticas fail-closed; la alerta JR limita la salud; las oportunidades JR nunca optimizan por ROI | **Completo** | `crm04_08_policy`, prueba de tope del Health Score | — | — | — | — | Una alerta crítica JR sin revisar impide «Bueno» o «Excelente» |
| 14 | Juego responsable y cumplimiento | Tasa de fraude | **Bloqueado** | KPI `fraud_rate` bloqueado | No hay fuente de fraude | Integrar el feed antifraude | P2 | SS1 | — |
| 15 | Monitoreo y alertas | Alertas de KPI con severidad, reconocimiento auditado, umbrales | **Completo** | `kpi_alerts_payback` | — | — | — | — | — |
| 16 | Action Center | Crear acciones desde una alerta u oportunidad (idempotente), asignar, flujo de estados, nota obligatoria, SLA por severidad, vencidas, KPI al resolver, auditoría, CSV | **Completo** (nuevo) | prueba «ciclo de vida del Action Center», captura `2-centro-de-acciones.png` | Se guarda en memoria: no persiste en PostgreSQL | Tabla `actions` con RLS | P1 | — | Las acciones sobreviven a un reinicio del web |
| 17 | Administración | Roles en el servidor, tenants aislados, llaves de servicio por alcance | **Completo** | `api_permissions`, `integration_auth`, e2e stack `roles` | — | — | — | — | — |
| 18 | Reportes y exportación | CSV con BOM en tablas, acciones y diccionario de KPI | **Completo** | prueba CSV del Action Center | No hay PDF ni envío programado | Reporte programado (comunicación externa: requiere aprobación) | P3 | — | — |
| 19 | Diccionario de KPI | 27 KPI con 13 atributos (definición, fórmula, fuente, periodo, unidad, objetivo, actual, anterior, variación, confianza, muestra, responsable, acción), con estado medido, muestra insuficiente o bloqueado | **Completo** (nuevo) | `kpiDictionary`, `GET /kpis/dictionary`, captura `3-diccionario-kpis.png` | 4 KPI bloqueados por falta de fuente | — | — | — | Ningún KPI bloqueado muestra valor |
| 20 | Motor de oportunidades | Desde alertas, reasignación de presupuesto con supuesto explícito, calidad de datos; P1, P2, P3 | **Completo** (nuevo) | prueba «orden y supuestos de las oportunidades» | Las reglas son heurísticas declaradas, no un modelo | Medir el acierto con las acciones resueltas (`kpi_after`) | P3 | — | Cada oportunidad muestra su supuesto |
| — | Sistema de diseño SS1 | Tokens #062B3D, #FFD21F, #F5B700, #F4F7E8, #087A78 y #FF7A1A; tema oscuro (predeterminado) y claro; menú agrupado y compacto; favoritos; búsqueda y paleta de comandos (Ctrl/⌘ K) | **Completo** (nuevo) | capturas 1, 4, 5 y 6; barrido axe en ambos temas | — | — | — | — | WCAG 2.2 AA de contraste en ambos temas |
| — | Contrato PAM en vivo | Lectura real de jugadores, transacciones y bonos | **Bloqueado** | `npm run pam:contract` → `con_discrepancias` (igual que la línea base) | La API de SS1 responde 401 y el admin pide 2FA; no se entregó un token | Token de solo lectura en los secretos de red del entorno, o un usuario de servicio | **P0** | SS1 | El contrato pasa contra el sandbox de SS1 |

## 3. Product Readiness Score

Cada dimensión se puntúa solo con la evidencia de §1 y §2. Hay dos usos: **demo / piloto controlado con datos sintéticos** y **producción con datos reales**.

| Dimensión | Peso | Demo / piloto | Producción | Evidencia |
|---|---|---|---|---|
| Funcionalidad (20 módulos) | 25 | 80 | 45 | 14 de 20 módulos completos con datos sintéticos; juegos, soporte y fraude faltan; omnicanal y bonos simulados |
| Calidad y pruebas | 20 | 95 | 85 | 243/243, 17/17 y 19/19; falta una prueba de carga con datos reales |
| Seguridad, permisos y aislamiento | 15 | 90 | 80 | Roles en el servidor, RLS y llaves por alcance probados; faltan los roles nuevos y una revisión externa |
| Accesibilidad y UX | 10 | 90 | 90 | 0 violaciones de contraste en ambos temas, 390 px sin desborde, paleta de comandos con ARIA |
| Integración de datos | 20 | 70 | 10 | Sandbox completo; el PAM real está bloqueado (401 / 2FA) |
| Operación (persistencia y observabilidad) | 10 | 75 | 55 | PostgreSQL con RLS; el Action Center aún vive en memoria |
| **Total ponderado** | 100 | **83** | **53** | |

Lectura: el producto está listo para una **demo o piloto controlado con datos sintéticos**. **No está listo para producción** hasta cerrar la integración con SS1 (P0) y persistir el Action Center (P1).

## 4. Defectos corregidos en este incremento

| Defecto | Causa | Corrección | Evidencia |
|---|---|---|---|
| Desborde de 54 px en móvil | Botones nuevos de la barra superior | Bajo 900 px se ocultan el texto «Buscar», el atajo de teclado y el botón de menú compacto | e2e `mob.*` |
| Contraste del texto de error 4,24 | `--bad #FF8080` | `#FF9B9B` | axe oscuro |
| Contraste del chip DEMO 4,37 en tema claro | `--brand #087A78` sobre fondo teal suave | `--brand #066866` en tema claro | axe claro |
| Contraste de texto atenuado en hover 4,45 | `--muted #A9BEC7` | `#B4C7CF` | e2e `contests` |
| Contraste de botón ghost en hover 4,25 | Dorado sobre `--brand-soft` | Texto `--ink` en hover | e2e `formtest`, `gamification` |
| `Cannot read properties of null` al salir de Fidelidad | La carga asíncrona escribía en una pantalla que ya no estaba | Se verifica que `#lp` y `#lout` siguen en el DOM | e2e stack `roles` |
| «1 críticas», «1 acciones» | Plural fijo | `plural()` | captura 1 |

## 5. Cómo reproducir

```bash
npm ci && npm run typecheck && npm test
npm run build:static && npx playwright test --project=demo --trace off
# con PostgreSQL 16 local
DATABASE_URL=postgres://postgres:postgres@localhost:5432/crm_test npm test
E2E_DATABASE_URL=postgres://postgres:postgres@localhost:5432/crm_e2e npx playwright test --project=stack --trace off
```

## 6. Siguientes fases (en orden)

1. **P0 · Integración SS1.** Token de solo lectura o usuario de servicio sin 2FA para `api.syssoft1.com`, contrato PAM en verde contra el sandbox y lectura real de jugadores, transacciones y bonos.
2. **P1 · Persistir el Action Center** en PostgreSQL con RLS, con su prueba de reinicio en el e2e stack.
3. **P1 · Feed por juego.** Activa el componente «Portafolio» del Health Score y el módulo 9.
4. **P1 · Conciliación financiera** de GGR, NGR y bonos contra el cierre de SS1.
5. **P2 · Roles** `executive`, `finance` y `marketing` en el servidor y el admin; fuentes de soporte y fraude para los 4 KPI bloqueados.
6. **P3 · Reportes programados y medición del acierto** del motor de oportunidades (`kpi_after`).
