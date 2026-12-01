# SS1 Control Tower 360° · Auditoría del estado actual (AS-IS)

**Fase 0 · 1 de diciembre de 2026 · rama `feature/control-tower-360`.**

La auditoría se hizo sobre el código. **Regla de esta evolución: sumar, no remover.** Nada de lo que funciona se elimina. Los cambios de comportamiento que pide el prompt maestro y chocan con lo actual están en [CONFLICTOS.md](CONFLICTOS.md), a la espera de decisión.

## 1. Repositorios revisados

| Repositorio | Estado |
|---|---|
| `Merideck24/ss1-control-tower` | **Base de este trabajo.** Contiene el CRM y la gamificación (`crm-gamification/`) y el kit para el admin de SS1 (`integrations/ss1-admin/`) |
| `Merideck/SS1-CRM` | Público pero **vacío**: sin commits. No hay código que integrar |
| `Merideck/ss1-control-tower` | No admite lectura anónima (privado o inexistente). No se pudo revisar en esta sesión. Si tiene código distinto, hace falta acceso para compararlo |

## 2. Tecnología y arquitectura actual

| Pieza | Hoy |
|---|---|
| Lenguaje y ejecución | TypeScript sobre Node 22, que lo ejecuta de forma nativa. Unas 12.300 líneas en `src/`, sin framework de servidor |
| API | 145 operaciones en un catálogo único (`src/api/catalog.ts`). OpenAPI generada (`contracts/openapi.json`), cliente tipado para el admin y prueba de deriva entre catálogo y enrutador |
| Eventos | Ingesta normalizada con validación, deduplicación por `event_id`, cola de errores, reproducción (*replay*) y versionado por tipo. **Ahora 19 tipos de entrada** (14 + 5 nuevos). Contrato en `contracts/events.asyncapi.yaml` |
| Base de datos | PostgreSQL 16 con 9 migraciones, aislamiento por tenant (RLS), almacén de eventos, auditoría con cadena de hashes por escritor y libros durables (XP, monedas, boletos). Sin base, la demo corre en memoria |
| Procesos | Web, worker (con bloqueo consultivo) o ambos (`CRM_ROLE`). Sincronización entre réplicas por `updated_at` para operación y libros |
| Tiempo real | SSE por jugador con reanudación (`Last-Event-ID`); sondeo como respaldo |
| Bus | `InMemoryBus` detrás de la interfaz `EventBus`, para cambiar a Kafka o NATS sin tocar los módulos. Webhooks salientes firmados (HMAC) con reintentos y cola de muertos |
| Interfaz | Backoffice en un solo archivo (`public/index.html`, unas 2.700 líneas, sin framework) y teléfono del jugador. La demo estática se publica en GitHub Pages |
| Identidad y permisos | 7 roles y 35 permisos (RBAC), llaves de servicio con alcances, autorización de desarrollo por encabezados e identidad SS1 (`/admin/auth/me`) |
| Pruebas | 62 archivos con 239 pruebas unitarias y de integración (17 contra PostgreSQL) y 19 *specs* de navegador (axe y 390 px). CI con dos trabajos (`test` y `e2e` con postgres:16) |

## 3. Cobertura frente al prompt maestro (26 secciones)

**Estados:**
- **Existe:** funciona de punta a punta, con prueba.
- **Parcial:** existe una parte.
- **Falta:** no está.
- **Nuevo:** se agregó en esta fase.

| § | Tema | Estado | Qué hay (evidencia) | Qué falta |
|---|---|---|---|---|
| 04 | Arquitectura orientada a eventos, multi-tenant | Parcial | API-first, multi-tenant (RLS), multimarca, multimoneda (montos ISO), multi-idioma (ES/EN/PT en el jugador), políticas por mercado | Bus real (Kafka o NATS), multi-jurisdicción más allá de la política por mercado, *white-label* del backoffice |
| 05 | Customer Intelligence 360° | **Nuevo** (Player DNA) | Perfil 360 con procedencia (`src/profile`), RFM, ciclo de vida, personas, NBA. **Player DNA** (`GET /players/:id/dna`) con accesos por rol | Fuente real de soporte, VIP separado (C-1) |
| 06 | Player Journey Tracker | Parcial | Ruta del jugador de 11 etapas con acciones proactivas (`src/gamification/route.ts`). Constructor visual con nodos, condiciones, esperas, aprobación, simulación y versiones | 3 de las 14 etapas del prompt (Discovery, Customer Support, Voluntary Return como etapa propia; ver C-7) |
| 07 | Real-Time Event Engine | **Nuevo** (canónico) | Validación, deduplicación, cola de errores, reproducción, versionado, auditoría, latencia p50/p95/p99. **Flujo canónico de los 26 eventos mínimos** (`src/events/canonical.ts`) | *Tracing* distribuido (OpenTelemetry), *outbox* transaccional para el bus real |
| 08 | Automatic Action Engine / Automation Studio | Parcial | Recorridos con disparadores, condiciones, ramas, esperas, topes de frecuencia, presupuesto, aprobación, simulación, versiones, pausa general (*kill switch*), cola de fallas | Conectar las acciones proactivas de la ruta a recorridos; reversión de versión en un clic |
| 09 | Gamificación: 20 módulos | Parcial (16 de 20) | Ver §4 | Social, colecciones como módulo propio, personalización con IA, retos grupales |
| 10 | Fidelización avanzada | Parcial | Libro de XP, monedas, boletos, tienda con stock, catálogo de bonos con presupuesto, reversos compensatorios | Separar puntos de fidelidad y XP (C-2), vencimientos de puntos, recompensas de socios |
| 11 | VIP y reconocimiento | Parcial / **conflicto** | Niveles Bronce, Plata, Oro y Platino; medallas y logros | Los niveles avanzan con lo apostado (C-1) |
| 12 | Competencias y clasificación | Parcial | Torneos con reglas fijadas, inscripción con boletos que se ganan gratis, cierre conciliado, aprobación de resultados, concursos con sorteo verificable o jurado | Torneos por equipos, calendario, apelaciones; métricas de torneo que no dependan de apuestas (C-6) |
| 13 | Experience Center | Parcial | Centro de juego del jugador: pase, ruleta, medallas, retos, regalos, concursos, torneos, clasificación, logros, ocultarse. Movimiento reducido respetado | My VIP Status, Social Club, Help Center, controles de animación y notificaciones dentro del centro |
| 14 | Retención y calidad de experiencia | Parcial / **nuevo** | Impacto con grupo de control y D7/D30. Ahora entran tickets de soporte con satisfacción (`support.ticket.*`) | CES, análisis de fricción del recorrido, tablero de soporte |
| 15 | IA supervisada | Parcial | Copiloto con herramientas autorizadas por rol (`src/copilot`), redacción de contenido con moderación, detección de anomalías de KPI | Registro de modelo, versión y aprobación por recomendación; análisis de comentarios |
| 16 | Control Tower por áreas | Parcial | 20 pestañas (Control Tower, Perfil 360, Segmentos, Constructor, Aprobación, Analítica, Gamificación, Fidelidad, Plantillas, Políticas, Contenido en sitio, Juego responsable, Retos, Regalos, Clasificaciones, Concursos, Cola de fallas, Integraciones, Copiloto, Auditoría). Filtro por marca | Reorganización en las 20 áreas del prompt, filtros globales (mercado, moneda, canal, período) y *drill-down* uniforme |
| 17 | Analítica y BI | Parcial | Rendimiento de adquisición (CPA, costo por FTD, payback), impacto por recorrido y reto, métricas de gamificación con definiciones | Catálogo de métricas con fórmula, fuente, granularidad y responsable; D90; RTP y rendimiento por proveedor |
| 18 | Monitoreo | Parcial / **nuevo** | Latencia evento → decisión, cola de errores, cola de fallas, alertas de KPI y de política. **Flujo canónico con conteo por tipo en 24 h** | Mapa de operaciones, incidentes con responsable, salud de integraciones y base |
| 19 | Auditoría, seguridad y cumplimiento | Parcial | RBAC, mínimo privilegio, aislamiento por tenant, auditoría con cadena de hashes, secretos fuera del repositorio, protección que prevalece sobre lo comercial, cuatro ojos | MFA para administradores (depende del proveedor de identidad de SS1), política de retención de datos |
| 20 | Integraciones | Parcial | PAM de SS1 (contrato y validación), conectores, webhooks, llaves de servicio, kit Vue para el admin | Telegram y retail como canales de entrada, PAM y CRM externos, BI |
| 21 | Sistema de diseño | Parcial | Tokens SS1 en el centro de juego del jugador | Backoffice con los tokens SS1 (hoy usa el tema del admin de SS1) y documentación de componentes |
| 22 | Modelo de datos | Parcial | 9 migraciones (`docs/DATABASE.md`) | Entidades VIPTier, SocialProfile, Collection, Incident como tablas propias |
| 23 | Calidad de ingeniería | Parcial | Unitarias, integración, *end-to-end*, contrato (PAM, OpenAPI, AsyncAPI), accesibilidad, CI, migraciones | Carga, seguridad automatizada, *feature flags*, reversión automática, respaldo y recuperación |

## 4. Los 20 módulos de gamificación

| # | Módulo | Estado | Dónde |
|---|---|---|---|
| 1 | Smart Missions | Existe | `gamification/missions.ts` |
| 2 | Individual & Group Challenges | Parcial: individuales sí, grupales no | `gamification/challenges.ts` |
| 3 | Real-Time Rewards | Existe | Retos, regalos, ruleta, SSE |
| 4 | Instant Gifts | Existe | `gamification/gifts.ts` |
| 5 | Tournament Engine | Existe (C-6) | `gamification/games.ts` |
| 6 | Dynamic Leaderboards | Existe | `gamification/leaderboards.ts` |
| 7 | Contest Engine | Existe (falta el sorteo autorizado de SS1) | `gamification/contests.ts` |
| 8 | Achievement Engine | Existe | `gamification/achievements.ts` |
| 9 | Badges & Trophies | Existe | Insignias (misiones), medallas con rareza (`medals.ts`) |
| 10 | XP & Levels | Existe (C-1, C-2) | `loyalty/loyalty.ts`, `seasonPass.ts` |
| 11 | Reward Store | Existe | `gamification/store.ts` |
| 12 | Virtual Loyalty Currency | Existe | Monedas y boletos |
| 13 | Seasonal Experience Pass | Existe | `gamification/seasonPass.ts` |
| 14 | Free-to-Play Mini Games | Existe | Ruleta verificable, predicciones |
| 15 | Social Networking | **Falta** | — |
| 16 | Share Your Achievements | Existe | Tarjetas con enlace opaco y revocable |
| 17 | Digital Collections | Parcial | Álbum de medallas por sets; falta como módulo general |
| 18 | AI Personalization | Parcial | NBA y personas; falta personalización de retos |
| 19 | Responsible Gaming & Protection | Existe | `safeguards.ts`, `policy/`, `risk/`, pausa en todas las mecánicas |
| 20 | Control Tower & Analytics | Existe | Pestañas de gamificación, impacto, tareas |

## 5. Deuda técnica y defectos encontrados en esta auditoría

| # | Hallazgo | Estado |
|---|---|---|
| A-1 | El AsyncAPI escrito a mano no tenía `loyalty.level_up` ni `player.activity`, que el código ya aceptaba | **Corregido** y con prueba de deriva (`test/events_canonical.test.ts`) |
| A-2 | El evento canónico `player.registered` copiaba el correo enmascarado | **Corregido**: el flujo filtra campos personales en un solo lugar |
| A-3 | La tabla de decisiones de Player DNA se desplazaba sin foco de teclado (axe) | **Corregido** |
| A-4 | Dos pruebas de servidor dependen de la hora real: fallan entre las 22 y las 8 de Bogotá por el horario silencioso | Se omiten con motivo explícito en ese horario; falta un reloj inyectable en el servidor |
| A-5 | Pruebas de navegador de servidor inestables bajo carga (Constructor, navegación por rol) | Abierto; ahora muestran el mensaje de error para diagnosticarlas |
| A-6 | La interfaz es un archivo único de unas 2.700 líneas | Abierto: separar en componentes con los tokens SS1 es parte de la Fase 2 |
| A-7 | Gamificación y operación se cargan al arrancar, sin sincronizar entre réplicas de la web | Abierto (ya estaba en CONTINUIDAD) |
| A-8 | Varios servicios exponen un solo gancho `onX` (los usa la persistencia) | Mitigado: se agregaron listas de oyentes (`listeners`) para no pisar ganchos |
| A-9 | 14 operaciones de la API no tenían pantalla (ajuste de monedas, conciliación, alta y reconstrucción de torneos, verificación de giros, tienda, predicciones, catálogo de disparadores y sincronización SS1, llaves de servicio, etapas de la ruta, temporada, destinatarios de regalos) y la ruleta no se podía crear por API | **Corregido**: todas tienen pantalla salvo la moderación de contenido (`content/moderate`), que sigue solo por API; nueva operación `POST /gamification/minigames` con validación |
| A-10 | El jugador no podía elegir menos animación ni desactivar lo social, ni veía su etapa explicada | **Corregido**: secciones «Mi recorrido», «Preferencias y protección» y «Ayuda» en el centro de juego; `POST /players/:id/experience-preferences` |

## 6. Qué se reutiliza

Todo. El TO-BE ([ARQUITECTURA_TO_BE.md](ARQUITECTURA_TO_BE.md)) es una capa por encima del sistema actual:
- **Perfil 360 → Player DNA.**
- **Auditoría e ingesta → flujo canónico.**
- **Ruta del jugador → Journey Tracker.**
- **Recorridos → Automation Studio.**
- **Centro de juego → Experience Center.**
