# Informe QA y UX · 7 de diciembre de 2026

**Rama `feature/control-tower-360`.** Parte de `ee02b0b`, integra `e3b6453` de `main` (logo del menú lateral, del equipo) y agrega este incremento.

**Entorno:**
- Contenedor Linux con Node 22.
- PostgreSQL 16 local (puerto 55432).
- Chromium de Playwright.
- La demo pública (GitHub Pages) sirve `main` (`e3b6453`). Esta rama todavía no está publicada: la fusión espera autorización.

## 1. Línea base (repetida antes de cambiar nada)

| Comando | Resultado | Nota |
|---|---|---|
| `npm run typecheck` | OK | Incluye el kit del admin (`integrations/ss1-admin`) |
| `npm run build:static` | OK | |
| `npm test` (con `DATABASE_URL`) | 264 de 264 | Coincide con lo reportado el 3 de diciembre |
| Lint | **No existía** | Se agregó en este incremento (§3) |

## 2. Producción: los cuatro pendientes del QA anterior

Cada pendiente se reprodujo antes de corregirlo. El guion `scratchpad/rep/repro.ts` levanta 2 réplicas web sobre la misma base.

| Pendiente | Reproducción (antes) | Corrección | Evidencia (después) |
|---|---|---|---|
| **1. Catálogo entre réplicas** | B no veía el artículo ni la ruleta publicados en A sin reiniciar | Versión del catálogo por tenant (`catalog_versions`). Cada ciclo recarga ruletas, tienda con el stock autoritativo, predicciones, políticas y la propuesta de migración | `test/db_replicas.test.ts`: B ve la publicación, la pausa y la reposición |
| **2. Saldo de puntos y stock** | Con stock 1, el último artículo se entregó dos veces. Con 150 monedas se cumplieron dos canjes de 100. La base rechazó el cargo y **el lote entero se perdió en silencio** | El canje reserva en una sola transacción: solicitud única, tope por jugador, stock (`CHECK ≥ 0`) y saldo de monedas o puntos (`CHECK ≥ 0`). El reembolso devuelve stock y saldo. Si un lote falla, se reintenta asiento por asiento y el rechazado queda en `persistence_failures` y visible en el Control Tower | `db_replicas`: un solo canje entre dos réplicas simultáneas, con monedas y con puntos. La misma solicitud no cobra dos veces. El saldo nunca es negativo. Un asiento rechazado queda registrado y el válido del mismo lote se guarda |
| **3. Preferencia antigua** | `/players/:id/gamification-preference` solo en memoria | Se guarda como evento `player.preference.updated { gamification }`; la proyección la aplica en todas las réplicas, en el worker y al reiniciar | `db_replicas`: la otra réplica la aplica, Perfil 360 la muestra y sobrevive al reinicio |
| **4. Migración y juego responsable** | Acreditaba también a jugadores con restricción | El saldo histórico se **reconoce** pero queda **retenido**. El jugador sale en una migración posterior cuando Cumplimiento confirme la regla (`CRM_MIGRATION_CREDIT_RESTRICTED=1`). Desactivar la gamificación no cuenta como restricción | `review_fixes`: retenido con motivo y no acreditado; sale cuando se activa la regla |

Los 17 arreglos del QA anterior siguen con sus pruebas en verde (`review_fixes`, `flows_close`, `db_canonical_outbox`).

## 3. Defectos de este incremento

| Defecto | Cómo se encontró | Corrección | Evidencia |
|---|---|---|---|
| El indicador de Cumplimiento leía `process.env` dentro de la demo de navegador | `browser_bundle.test.ts` falló | Lectura protegida con `globalThis` | La prueba pasa |
| Error de JavaScript intermitente con el rol `support` en la prueba de servidor | 1 de 4 corridas completas | La carga de Fidelidad (móvil) ignora la respuesta si la vista cambió; la prueba de roles ahora registra la traza del error | No se reprodujo en 2 corridas completas ni en 3 dirigidas. **No se puede afirmar que sea la causa:** sigue abierto como A-5, ahora con diagnóstico |
| La CI falló dos veces en `stack/journeys.spec`: tras aprobar, el recorrido volvía a «pendiente» | CI de `c482045` (captura y contexto descargados) | La sincronización web/worker leía la base justo antes de que el proceso aprobara y pisaba el estado local; la consulta de versión del catálogo agregada en este incremento alargó el ciclo y la hizo visible. Ahora enviar y aprobar actualizan `updated_at`, y `restore` no reemplaza una versión local por una copia más vieja | `review_fixes`: la prueba nueva falla sin la corrección y pasa con ella. `journeys.spec` pasó 3 de 3 en local |
| Sin lint | Línea base | ESLint con las reglas recomendadas de TypeScript, más `npm run lint` en CI. Se corrigieron 12 hallazgos reales: imports sin uso, BOM invisible escrito como `﻿`, `prefer-const` | `npm run lint` sale con 0 |

## 4. Resultado final del incremento

| Comando | Resultado |
|---|---|
| `npm run typecheck` | OK |
| `npm run lint` | 0 problemas |
| `npm test` con PostgreSQL | **271 de 271** (incluye `db_replicas` con 2 réplicas y `bi.test`) |
| `npx playwright test --project=demo` | 18 de 18 (incluye BI con axe) |
| `npx playwright test --project=stack` | 19 de 19 en las corridas posteriores; 1 fallo intermitente antes de la corrección (ver §3) |
| Carga | **No ejecutada.** No hay un entorno representativo; queda en el siguiente incremento |

## 5. UX

**Operadores de SS1:** 0 de 5 sesiones. El guion y la rúbrica están listos en `docs/usabilidad/GUION.md`. Cubren:
- encontrar a un jugador y explicar su estado;
- crear y aprobar un recorrido;
- diagnosticar una supresión;
- reprocesar una falla;
- conciliar un KPI.

Faltan las personas: lo coordina SS1.

**Jugador (móvil):**

| Se verifica | Prueba |
|---|---|
| Progreso, requisitos, vencimientos y preferencias | `hub.spec` |
| Reducir movimiento | `hub.spec` |
| Desactivar lo social sin perder el progreso | `hub.spec` |
| Sin violaciones de axe | Pruebas de navegador |
| 390 px sin desbordes | Pruebas de navegador |

**Contraste y foco:** se revisan con axe. Una prueba manual solo con teclado sigue pendiente para la sesión con operadores.
