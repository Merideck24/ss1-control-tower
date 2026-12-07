# Matriz competitiva de 35 capacidades · incremento del 7 de diciembre de 2026

**Rama y referencia:**
- Rama `feature/control-tower-360`.
- Referencia histórica del QA: commit `52904df` (3 de diciembre).
- Este incremento parte de `ee02b0b` e integra `e3b6453`, el cambio del equipo en `main` del 6 de diciembre.

**Escala:** la misma del benchmark ([EVALUACION_COMPETITIVA.md](EVALUACION_COMPETITIVA.md)). Las ponderaciones no cambiaron.

**Fuentes y reglas:**
- **Notas de los referentes:** salen de fuentes públicas revisadas el 3 de diciembre. Lo que no está documentado se marca «n/d» y no cuenta como ventaja de SS1.
- **Cuándo sube una nota:** solo con una prueba que pasa antes de declararla.
- **Madurez de producción:** se califica por separado (capacidad 35).

**Leyenda:**
- **Δ:** cambio de nota en este incremento.
- **Dep.:** dependencia externa que bloquea subir más.
- **Prioridad:** P1 es producción y canales; P2, el impacto alto para el operador o el jugador; P3, el resto.

| # | Capacidad | Base | Nueva | Δ | Líder (nota) | Brecha residual | Prioridad | Prueba de aceptación y evidencia | Dep. |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ingesta en tiempo real | 7 | 7 | — | FT, OPT (9) | Sin Kafka de entrada ni pruebas de volumen | P2 | `crm01_profile_ingestion`, `pam_contract` | Volumen real y broker de SS1 |
| 2 | Perfil 360 y Player DNA | 8 | 8 | — | FT, OPT (8) | — | P3 | `player_dna`, `review_fixes` (motivo de protección oculto) | — |
| 3 | Flujo de eventos saliente | 7 | 7 | — | FT, SMA (8) | No se probó con el binario oficial de NATS (la sesión no permite ejecutarlo); no hay Kafka | P2 | `db_canonical_outbox` (outbox con reintento y vaciado de 1.200 eventos) | Binario de NATS o broker de SS1 |
| 4 | Segmentos, RFM y ciclo de vida | 8 | 8 | — | OPT (9) | Recálculo incremental | P3 | `crm02_segments` | — |
| 5 | Modelos predictivos | 6 | 6 | — | FT, OPT (9) | Calibrados solo con datos sintéticos | P2 | `models` | **Datos reales autorizados** |
| 6 | Ruta del jugador (13 etapas) | 8 | 8 | — | OPT (8) | — | P3 | `player_route_full`, `decisions_360` (C-7) | — |
| 7 | Constructor de recorridos | 8 | 8 | — | OPT (9) | Comparar versiones lado a lado | P3 | `journey_builder`, `db_runtime` | — |
| 8 | A/B/n, bandit y control | 8 | 8 | — | OPT (9) | Control estable por mensaje | P3 | `crm09_experiments`, `ab_bandit` | — |
| 9 | Anti-solapamiento y topes | 8 | 8 | — | SMA (8) | — | P3 | `crm04_08_policy` | — |
| 10 | Mejor acción siguiente | 6 | 6 | — | OPT (9) | Son reglas, no un modelo aprendido | P2 | `nba` | Datos reales |
| 11 | Contenido con IA y moderación | 7 | 7 | — | OPT (8) | — | P3 | `content_ai`; moderación en Plantillas (e2e M.1) | — |
| 12 | Copiloto y agentes | 6 | 6 | — | FT, OPT (9) | Faltan propuestas de campaña con aprobación y servidor MCP de solo lectura | P2 | `copilot` | — |
| 13 | Canales reales | 4 | 4 | — | FT, OPT, SMA (9) | Transporte simulado | **P1** | `channels_inbox` (simulado) | **Bot y sandbox de Telegram del admin; proveedores aprobados** |
| 14 | Contenido en sitio y bandeja | 7 | 7 | — | GR8, OPT, SMA (8) | — | P3 | `onsite` | — |
| 15 | Niveles y reconocimiento | 8 | 8 | — | DUO, FN (9) | — | P3 | `decisions_360` (C-1 y C-5) | — |
| 16 | Misiones y retos | 8 | 8 | — | FN (10) | Retos cooperativos | P2 | `gamification_challenges` | — |
| 17 | Torneos y clasificaciones | 8 | 8 | — | FT, SMA (9) | Torneos por equipos | P2 | `gamification_tournaments`, `flows_close` | — |
| 18 | Mini-juegos | 7 | 7 | — | OPT, SMA (9) | Solo 2 tipos | P3 | `gamification_wheel`, `review_fixes` (hallazgo 15) | Producto y Cumplimiento |
| 19 | **Tienda con monedas y puntos** | 7 | **8** | **+1** | SMA (9) | Regalar moneda entre jugadores (decisión de producto) | — | **`db_replicas`: el último artículo se entrega una sola vez con canjes simultáneos desde 2 réplicas; el saldo nunca queda negativo; la misma solicitud no cobra dos veces; la reposición se ve en la otra réplica** | — |
| 20 | Medallas y colecciones | 8 | 8 | — | SMA (9) | — | P3 | `gamification_season` | — |
| 21 | Pase de temporada | 8 | 8 | — | FN (10) | — | P3 | `gamification_season` | — |
| 22 | Predicciones y concursos | 8 | 8 | — | SMA (9) | — | P3 | `gamification_contests`, `store_predictions` | Mecanismo de sorteo autorizado de SS1 |
| 23 | Jackpots | 1 | 1 | — | SMA (9) | No existe | P2 | — | **Decisión de Producto y Cumplimiento** |
| 24 | Social | 4 | 4 | — | FN (10), DUO (9) | Faltan amigos, equipos y retos en grupo | P2 | — | Decisión de producto |
| 25 | Centro de juego (experiencia) | 8 | 8 | — | DUO (10) | — | P3 | `hub.spec` (axe, 390 px, preferencias) | — |
| 26 | Salvaguardas de juego responsable | 9 | 9 | — | SS1 | — | Transversal | `review_fixes`, `decisions_360` y la retención de la migración C-2 en `review_fixes` | — |
| 27 | Gobierno y auditoría | 9 | 9 | — | SS1 | — | Transversal | `db_canonical_outbox` (políticas persistidas) | — |
| 28 | Topes de incentivos y presupuestos | 8 | 8 | — | OPT (8) | — | P3 | `decisions_360` (C-4), `review_fixes` (hallazgo 2) | — |
| 29 | Incrementalidad | 8 | 8 | — | OPT (9) | — | P3 | `journey_impact`, `gamification_impact` | — |
| 30 | KPI financieros | 8 | 8 | — | FT, OPT (8) | Las definiciones son una **propuesta**: falta la aprobación de Finanzas de SS1 | P2 | `kpi_alerts_payback`; `bi` (RTP, NGR, corte local) | **Finanzas de SS1** |
| 31 | **Tableros, reportes y exportación** | 7 | **8** | **+1** | FT, OPT, SMA (8) | Falta conciliar contra reportes reales | P2 | **`bi.test`: reporte diario, semanal y mensual con reversos y corte a medianoche de Bogotá; rankings con mínimo de muestra, atípicos, potencial y emergentes; conciliación con fixture sintético; CSV. e2e B.1 a B.3 con axe** | **Acceso de solo lectura a los reportes de SS1** |
| 32 | API, OpenAPI y cliente | 8 | 8 | — | SMA (9) | Faltan SDKs móviles (según los consumidores previstos) | P3 | `integration_api` (156 operaciones, sin deriva) | — |
| 33 | Webhooks salientes y bus | 7 | 7 | — | FT, SMA (8) | Kafka | P2 | `outbound_webhooks`, `db_canonical_outbox` | Broker de SS1 |
| 34 | Multimarca y aislamiento | 8 | 8 | — | FT (9) | — | P3 | `db_postgres` (RLS), RLS de la migración 012 | — |
| 35 | **Madurez de producción** | 3 | **4** | **+1** | OPT (10) | Sin clientes, sin proveedores reales, sin pruebas de carga, la interfaz es un solo archivo y no hay certificación | **P1** | **`db_replicas`: 2 réplicas consistentes; saldos y stock con restricciones en PostgreSQL; un lote rechazado ya no se pierde en silencio; lint en CI** | PAM real, piloto con operadores, proveedores |

## Notas por módulo (misma fórmula: promedio de sus capacidades)

| Módulo | 3 de diciembre | 7 de diciembre | Meta | Para llegar a 8 |
|---|---|---|---|---|
| A. Datos y perfil | 7,3 | 7,3 | 8 | Volumen y broker real (1 y 3) |
| B. Segmentación y predicción | 7,3 | 7,3 | 8 | Modelos con datos reales (5) |
| C. Recorridos | 8,0 | 8,0 | 8 | Cumplida |
| D. IA | 6,3 | 6,3 | 8 | Agentes con aprobación y MCP de solo lectura (12); NBA aprendida (10) |
| E. Canales | 5,5 | 5,5 | 8 | **Telegram y proveedores reales** (13) |
| F. Gamificación | 6,8 | 6,9 | 8 | Social (24) y jackpots (23), según decisión |
| G. Juego responsable y gobierno | 8,7 | 8,7 | 8 | Cumplida |
| H. Medición y BI | 7,7 | **8,0** | 8 | Cumplida en funcionalidad; falta conciliar con datos reales |
| I. Integración (32 a 34) | 7,7 | 7,7 | 8 | Kafka o broker de SS1 (33) |
| **Funcionalidad (1 a 34)** | **7,2** | **7,3** | ≥ 8 por módulo | — |
| **Madurez de producción (35)** | **3** | **4** | — | Piloto real |

**Por qué no subo más notas:** varias capacidades ya están completas en funcionalidad, pero el siguiente punto depende de evidencia que no se puede producir con datos sintéticos. Son las filas 5, 10, 13, 30 y 31 (en su conciliación real) y 35. Para esas, la dependencia externa está en la columna «Dep.» y en `CONTINUIDAD.md`.

## Mejora transversal de UX (7 de diciembre, después de este corte)

El incremento de interfaz, recorridos y reportes **no cambia las notas** de esta matriz. Las razones y la evidencia por módulo están en [ux/MEJORA_TRANSVERSAL.md](ux/MEJORA_TRANSVERSAL.md):
- mejora la facilidad y la continuidad (sonda: 1 de 9 tareas con camino directo antes, 9 de 9 después);
- la validación con operadores sigue en 0 de 5.

Se revisan cuando haya sesiones:
- la campaña guiada, en el módulo C;
- la línea de tiempo unificada del perfil, en el módulo A.
