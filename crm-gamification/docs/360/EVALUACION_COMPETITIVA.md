# SS1 CRM y Gamificación · QA completo y evaluación competitiva

**3 de diciembre de 2026 · rama `feature/control-tower-360` (commit `52904df`).**

Se compara con GR8 Tech, Fast Track, Optimove y Smartico (CRM y gamificación para iGaming), y con Duolingo y Fortnite como referentes de gamificación de consumo.

## 1. Cómo se evaluó

**SS1, medido:**
- **Pruebas:** 264 unitarias y de integración, contra PostgreSQL real. En el navegador, 18 sobre la demo y 17 contra el servidor; las 2 omitidas dependen del horario silencioso.
- **Mutaciones:** se rompieron a propósito tres reglas y su prueba falla en los tres casos.
- **Prueba en vivo con el servidor real:** 21 de 21 comprobaciones. Usa PostgreSQL y un receptor con protocolo NATS. El binario oficial de NATS no se pudo ejecutar en esta sesión.
- **Revisión independiente del código:** encontró 21 hallazgos. Se corrigieron 17 y quedan 4 pendientes (§4).

**Competidores, solo información pública:**
- **Qué se usó:** sitios oficiales, documentación y prensa del sector; las cifras de rendimiento son de los propios proveedores.
- **Qué no:** ningún producto se probó en uso real.
- **Cómo se puntúa:** lo que no está documentado se marca «n/d» y recibe como máximo 4.
- **Contexto:** Optimove anunció la compra de Smartico (abril de 2026), pero las dos siguen como productos independientes. La gamificación de Optimove (Optimove Gamify) viene de la compra de Adact (marzo de 2025).

**Escala de 1 a 10:**

| Nota | Significado |
|---|---|
| 10 | Referente del mercado, probado en producción a escala |
| 8 | Completo y sólido |
| 6 | Funciona, con vacíos visibles |
| 4 | Parcial o solo documentado de forma vaga |
| 1 | No existe |

**SS1 se puntúa por la funcionalidad, no por la madurez de producción.** Hoy funciona con datos sintéticos y canales simulados. La madurez de producción va en una fila aparte (35).

## 2. Notas por funcionalidad

Columnas: SS1 · GR8 Tech (GR8) · Fast Track (FT) · Optimove (OPT) · Smartico (SMA) · Duolingo (DUO) · Fortnite (FN). Un guion significa que no aplica.

### A. Datos y perfil 360

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia de SS1 y diferencia principal |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ingesta en tiempo real (API, webhook firmado, CSV) | 7 | 5 (n/d) | 9 | 9 | 8 | — | — | Idempotente, con procedencia por campo. No hay Kafka de entrada ni pruebas de volumen. FT, OPT y SMA aceptan Kafka/RabbitMQ; OPT, además, consultas sin copia sobre Snowflake |
| 2 | Perfil 360 y Player DNA | 8 | 4 (n/d) | 8 | 8 | 7 | — | — | Rasgos explicables y acceso por sección: protección, finanzas y auditoría. El motivo de protección se oculta a los roles que no son de juego responsable |
| 3 | Flujo de eventos saliente | 7 | 3 (n/d) | 8 | 7 | 8 | — | — | 26 eventos canónicos con outbox, reintento y adaptador NATS; sin Kafka. SMA tiene webhooks salientes en tiempo real |

### B. Segmentación, ciclo de vida y predicción

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 4 | Segmentos dinámicos, RFM y ciclo de vida | 8 | 7 | 8 | 9 | 8 | — | — | Combinaciones Y/O/NO, foto de la audiencia, RFM y personas. OPT tiene microsegmentos que se recalculan continuamente |
| 5 | Modelos predictivos: abandono, valor de vida (LTV), VIP temprano, propensión | 6 | 6 | 9 | 9 | 8 | — | — | Modelos explicables con validación temporal, pero calibrados solo con datos sintéticos. FT tiene Singularity, True Value y Greco; OPT dice tener más de 20 modelos; SMA tiene 8 |
| 6 | Ruta del jugador (13 etapas) con tareas proactivas verificadas contra la política | 8 | 6 | 7 | 8 | 7 | — | — | Etapas Descubrimiento y Soporte; una acción bloqueada muestra el motivo. Es un diferencial: ningún competidor publica una ruta con este detalle |

### C. Recorridos y experimentación

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 7 | Constructor visual con versiones, aprobación y simulación | 8 | 8 | 8 | 9 | 8 | — | — | Lienzo sin JSON, firma de cada versión y aprobación por otra persona |
| 8 | Pruebas A/B/n, bandit y grupos de control con intervalo de confianza del 95 % | 8 | 6 | 7 | 9 | 8 | 8 | — | OPT pone grupos de control en cada mensaje; SMA permite grupos de control «fijos». DUO usa un bandit para sus recordatorios |
| 9 | Anti-solapamiento y topes de frecuencia por canal | 8 | 7 | 7 | 6 (n/d) | 8 | 7 | — | Topes diarios, semanales y por canal, horario silencioso y prioridad entre recorridos |

### D. Inteligencia artificial

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 10 | Mejor acción siguiente | 6 | 6 | 8 | 9 | 6 | — | — | Incluye «no contactar» y exclusión por política, pero son reglas, no un modelo aprendido. OPT tiene un agente que decide audiencia, oferta y momento |
| 11 | Contenido generado con IA y moderación | 7 | 6 | 7 | 8 | 7 | — | — | Borrador con IA, moderación determinista y aprobación; la moderación ya tiene pantalla. OPT tiene un agente creativo; SMA, Vibe Studio |
| 12 | Copiloto y agentes | 6 | 3 (n/d) | 9 | 9 | 8 | — | — | Copiloto con herramientas tipadas. Por decisión del plan no hay agentes autónomos. FT tiene agentes con aprobación; OPT y SMA, servidor MCP |

### E. Canales

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 13 | Correo, SMS, push, WhatsApp y Telegram | 4 | 7 | 9 | 9 | 9 | 9 | 7 | Los adaptadores, recibos y reglas están, pero el transporte es simulado: falta conectar proveedores reales. FT integra más de 20 proveedores; OPT llega también a medios pagados; SMA a WhatsApp, Viber y Telegram |
| 14 | Contenido en sitio, banners y bandeja del jugador | 7 | 8 | 7 | 8 | 8 | — | — | Contenido por segmento, bandeja con lecturas y tiempo real por SSE |

### F. Gamificación

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 15 | Niveles de fidelidad y escalera de reconocimiento | 8 | 6 | 8 | 7 | 8 | 9 | 9 | Dos escaleras: la de reconocimiento (Explorer → Elite) sube solo con actividad y medallas; lo apostado no cuenta. SMA permite bajar de nivel |
| 16 | Misiones y retos | 8 | 8 | 8 | 8 | 9 | 9 | 10 | Secuenciales, secretos, con grupo de control y aprobación por otra persona. FN tiene misiones diarias, semanales y de temporada; DUO, misiones con amigos |
| 17 | Torneos y clasificaciones | 8 | 8 | 9 | 5 (socios) | 9 | 9 | 9 | Ranking reproducible con hash, aprobación, entrada con boletos, métricas sin apuestas (C-6) y cancelación con devolución de boletos. SMA tiene torneos con entrada pagada; DUO, ligas semanales |
| 18 | Mini-juegos (ruleta y caja) | 7 | 7 | 7 | 9 | 9 | — | — | Azar verificable con compromiso de semilla, ahora con aprobación, pausa y topes. Solo 2 tipos, frente a más de 40 plantillas de OPT Gamify y ruleta, rasca y gana y cajas de SMA |
| 19 | Tienda con monedas y puntos | 7 | 8 | 8 | 6 | 9 | 8 | 9 | Monedas y puntos de fidelidad (C-2), stock seguro con canjes simultáneos, activar y desactivar artículos. FT permite regalar moneda; FN es referente de tienda, pero con críticas éticas |
| 20 | Medallas, logros y colecciones | 8 | 7 | 5 (n/d) | 7 | 9 | 8 | 8 | 19 medallas en 6 sets con álbum. SMA tiene colecciones de cromos deportivos |
| 21 | Pase de temporada | 8 | 2 (n/d) | 2 (n/d) | 2 (n/d) | 2 (n/d) | 5 | 10 | Gratis, 20 niveles y el XP de apuestas no avanza. Es un diferencial: ningún proveedor de iGaming documenta un pase |
| 22 | Predicciones, concursos y sorteos | 8 | 8 | 4 (n/d) | 7 | 9 | — | — | Predicciones gratuitas; concursos con jurado o sorteo de semilla verificable. GR8 tiene Totalizator y Toss; SMA, sorteos y premios repentinos |
| 23 | Jackpots (botes acumulados) | 1 | 2 (n/d) | 2 (n/d) | 3 (socios) | 9 | — | — | **No existen en SS1.** SMA tiene jackpots entre proveedores de juego |
| 24 | Social: amigos, equipos y grupos | 4 | 4 | 3 (n/d) | 3 | 5 | 9 | 10 | Solo alias, compartir un logro y ocultarse en las clasificaciones. Faltan amigos, equipos y misiones en grupo |
| 25 | Centro de juego del jugador (experiencia) | 8 | 8 | 7 | 7 | 9 | 10 | 9 | Tres idiomas, sin errores de accesibilidad (axe), opción de reducir animaciones, etapa explicada y ayuda |

### G. Juego responsable y cumplimiento

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 26 | Salvaguardas de juego responsable en todas las mecánicas | 9 | 4 (n/d) | 8 | 8 | 6 | 5 | 4 | Falla cerrada: restricción, caso abierto o señal reciente bloquean incentivos en todas las mecánicas, y la revisión de hoy cerró los vacíos de la ruleta y la tienda. DUO recibe críticas por la «ansiedad de racha»; FN pagó USD 520 M en el acuerdo con la FTC (2022) |
| 27 | Gobierno: aprobación por otra persona, auditoría encadenada y políticas versionadas | 9 | 5 (n/d) | 8 | 8 | 6 (n/d) | — | — | Aprobación por otra persona en torneos, ruletas, regalos, retos y migraciones. Las políticas ahora se guardan en la base |
| 28 | Topes de incentivos y presupuestos | 8 | 5 | 7 | 8 | 6 | — | — | Presupuesto por recompensa y tope mensual por mercado (C-4), que ahora sobrevive al reinicio. OPT tiene controles de «generosidad» y topes de presupuesto |

### H. Medición

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 29 | Incrementalidad con grupo de control | 8 | 5 | 7 | 9 | 7 | — | — | Intervalo de confianza del 95 %, D7/D30 y explica cuándo no hay grupo de control |
| 30 | KPI financieros: ROI, CPA, NGR, payback por cohorte, afiliados | 8 | 6 | 8 | 8 | 7 | — | — | Alertas de KPI con significancia |
| 31 | Tableros y exportación | 7 | 6 | 8 | 8 | 8 | — | — | Control Tower y CSV. SMA tiene un almacén en BigQuery; FT, Data Studio |

### I. Integración y plataforma

| # | Funcionalidad | SS1 | GR8 | FT | OPT | SMA | DUO | FN | Evidencia y diferencia |
|---|---|---|---|---|---|---|---|---|---|
| 32 | API documentada (OpenAPI), cliente tipado y llaves de servicio | 8 | 4 (n/d) | 8 | 8 | 9 | — | — | 152 operaciones, prueba de deriva y llaves con alcances. SMA tiene SDKs para JS, Swift, Kotlin y React Native |
| 33 | Webhooks salientes y bus | 7 | 4 (n/d) | 8 | 7 | 8 | — | — | Webhooks firmados; outbox con adaptador NATS |
| 34 | Multimarca y aislamiento entre tenants | 8 | 5 (n/d) | 9 | 6 (n/d) | 8 | — | — | RLS en PostgreSQL y políticas por marca y mercado |
| 35 | **Madurez de producción** (escala, clientes, certificaciones, proveedores reales) | **3** | 8 | 9 | 10 | 8 | 10 | 10 | Demo sintética, sin clientes ni certificación, la interfaz es un solo archivo y no hay pruebas de carga |

## 3. Notas por módulo

| Módulo | SS1 | GR8 | FT | OPT | SMA | Lectura |
|---|---|---|---|---|---|---|
| A. Datos y perfil | 7,3 | 4,0 | 8,3 | 8,0 | 7,7 | A la par en diseño; falta probar volumen y la entrada por Kafka |
| B. Segmentación y predicción | 7,3 | 6,3 | 8,0 | 8,7 | 7,7 | La ruta del jugador destaca; los modelos están calibrados con datos sintéticos |
| C. Recorridos y experimentación | 8,0 | 7,0 | 7,3 | 8,0 | 8,0 | A la par de los líderes |
| D. IA | 6,3 | 5,0 | 8,0 | 8,7 | 7,0 | Por debajo: faltan agentes con aprobación y un servidor MCP |
| E. Canales | 5,5 | 7,5 | 8,0 | 8,5 | 8,5 | **La brecha más grande:** no hay proveedores reales |
| F. Gamificación (11 funciones) | 6,8 | 6,2 | 5,7 | 5,8 | 7,9 | Fuerte en pase, reconocimiento, torneos y medallas; débil en jackpots y social |
| G. Juego responsable y cumplimiento | **8,7** | 4,7 | 7,7 | 8,0 | 6,0 | **El mejor del grupo** |
| H. Medición | 7,7 | 5,7 | 7,7 | 8,3 | 7,3 | Sólido |
| I. Integración (32 a 34) | 7,7 | 4,3 | 8,3 | 7,0 | 8,3 | Sólido |
| **Funcionalidad (1 a 34)** | **7,2** | **5,7** | **7,2** | **7,4** | **7,6** | En amplitud de funciones, SS1 está a la par de FT y cerca de OPT y SMA |
| **Madurez de producción (35)** | **3** | 8 | 9 | 10 | 8 | Lo que separa a SS1 de un producto comercial |

**Referentes de consumo.** DUO y FN siguen marcando el estándar en tres cosas que SS1 todavía no tiene completas:
- lo social: amigos, equipos y ligas;
- la progresión estacional: el pase de FN y las ligas semanales de DUO;
- el diseño de la experiencia del jugador.

De sus críticas, SS1 ya aplica estas lecciones:
- **Sin pérdida por inactividad:** no hay rachas que castiguen.
- **Moneda que no se compra:** los boletos y los puntos no se compran con dinero.
- **Probabilidades a la vista:** se publican y se pueden verificar con la semilla.
- **Sin presión:** no hay avisos de pérdida de estatus y se pueden reducir las animaciones y desactivar lo social.

## 4. QA: resultados de la revisión independiente

**Corregidos hoy (17), con una prueba de regresión cada uno** (`test/review_fixes.test.ts`, `test/flows_close.test.ts` y `test/db_canonical_outbox.test.ts`):
- **Juego responsable:**
  - La ruleta y la política central dejaban dar incentivos con una señal de riesgo reciente.
  - Un canje bloqueado consumía stock.
  - Player DNA mostraba el motivo de protección a roles que no son de juego responsable.
  - Un ticket de soporte abierto no frenaba las campañas.
- **Puntos y XP:**
  - El XP comprado con monedas (que salen de apostar) daba puntos y reconocimiento.
  - La migración de puntos acreditaba dos veces el XP de actividad.
  - La migración era casi imposible de aprobar en un tenant con actividad; ahora se aprueba sobre una foto que queda guardada.
- **Persistencia y tope:**
  - El tope mensual (C-4) no sobrevivía al reinicio y cada proceso contaba por su lado.
  - Se perdían al reiniciar las políticas por mercado, las ruletas y sus semillas, la tienda y su stock, las predicciones, los canjes y la propuesta de migración.
- **Preferencias del jugador:**
  - Desactivar «avisos» apagaba toda la gamificación y no se guardaba.
  - Volver a activar lo social no lo devolvía a las clasificaciones.
- **Otros:**
  - Un canje con puntos generaba dos eventos canónicos.
  - Una ruleta creada por API quedaba activa sin aprobación; ahora tiene aprobación, topes por premio y al menos 5 % sin premio.
  - Faltaba el precio en puntos en el formulario de la tienda.
  - Un `limit` negativo saltaba el máximo de la consulta de eventos.
  - Faltaba el 404 en los puntos de un jugador inexistente.
  - El filtro de datos personales no revisaba los detalles anidados.
  - El libro de fidelidad era lento por jugador; ahora tiene un índice.

**Pendientes (4), documentados:**
1. **Varias réplicas de la web:** el catálogo (ruletas, tienda, predicciones) se carga al arrancar y no se sincroniza entre réplicas en caliente. Es el A-7 de la auditoría. La solución es releer por versión en cada ciclo.
2. **Saldo de puntos entre réplicas:** la base no tiene restricción de saldo de puntos como la de monedas, así que dos réplicas podrían canjear a la vez y dejarlo negativo. Además, si falla un lote de escritura, se pierde el lote entero. La solución es una tabla de saldos con bloqueo por fila y reintentar el lote.
3. **Preferencia antigua sin guardar:** la preferencia `/players/:id/gamification-preference` (anterior al 360) vive solo en memoria. Hay que pasarla a un evento persistido.
4. **Migración y protección:** la migración acredita su saldo también a jugadores con restricción de juego responsable. Es intencional (es un saldo que ya tenían y no pueden usarlo mientras dure la restricción), pero cumplimiento debe confirmarlo.

## 5. Qué haría para subir la nota (por impacto)

1. **Canales reales (5,5 → 8):** conectar correo, SMS y WhatsApp/Telegram con proveedores, empezando por el canal de Telegram del admin de SS1.
2. **Madurez de producción (3 → 6):** integración real con el PAM de SS1, pruebas de carga, separar la interfaz en componentes (A-6) y sincronizar entre réplicas (pendientes 1 y 2).
3. **Jackpots y sorteos programados (1 → 7):** el bote se financia con presupuesto de marketing y no con apuestas, se gobierna con topes y se pausa por juego responsable.
4. **Social opcional (4 → 7):** equipos y misiones en grupo, ligas semanales al estilo de Duolingo sin castigo por inactividad, y que todo se pueda desactivar.
5. **IA (6,3 → 8):** agentes que proponen campañas que aprueba otra persona, como hace Fast Track, y un servidor MCP de solo lectura para analistas.
6. **Mini-juegos (7 → 9):** rasca y gana, cajas y preguntas, con el mismo azar verificable.

**Fuentes de los competidores:**
- GR8 Tech: [CRM](https://gr8.tech/crm/), [IA](https://gr8.tech/artificial-intelligence/), [Bonus Shop](https://europeangaming.eu/portal/latest-news/2025/08/15/189421/gr8-tech-launches-crm-bonus-shop-to-boost-player-engagement-and-retention/).
- Fast Track: [sitio](https://www.fasttrack.ai/), [Rewards](https://www.fasttrack.ai/en/rewards), [IA y agentes](https://igamingbusiness.com/company-news/fast-track-enables-fully-agentic-workflows-for-crm/), [integración](https://www.fasttrack.ai/en/resources/integration).
- Optimove: [iGaming](https://www.optimove.com/industries/igaming), [Gamify](https://www.optimove.com/platform/gamify), [MCP](https://www.optimove.com/platform/optimove-ai/mcp), [compra de Smartico](https://sbcnews.co.uk/marketing/2026/04/07/optimove-seals-smartico-deal-to-advance-positionless-marketing-in-igaming/).
- Smartico: [gamificación](https://www.smartico.ai/products/gamification), [modelos](https://www.smartico.ai/products/ai-models), [jackpots](https://www.smartico.ai/products/jackpots), [integración de datos](https://help.smartico.ai/welcome/technical-guides/data-integration).
- Duolingo: [ligas](https://blog.duolingo.com/duolingo-leagues-leaderboards/), [recordatorios con bandit (KDD 2020)](https://research.duolingo.com/papers/yancey.kdd20.pdf).
- Fortnite: [pases y XP](https://www.epicgames.com/help/c-34254770/c-33726977/a20455513), [acuerdo con la FTC](https://www.epicgames.com/site/news/epic-ftc-settlement-and-moving-beyond-long-standing-industry-practices).
