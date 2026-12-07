# SS1 · CRM, Gamificación e IA (MVP)

Módulo integrado al PAM, al servicio de bonos y al Control Tower de SS1. Implementa el alcance MVP (CRM-01 a CRM-09) del [plan de requisitos](docs/PLAN.md), un libro de fidelidad con asientos compensatorios (base de CRM-10) y un copiloto de IA con permisos acotados.

> **Estado:** prototipo funcional con almacenamiento en memoria y **datos sintéticos**. Piloto propuesto: RumbaWin (CO, ES primero), con aislamiento validado con dos tenants. No conectar a producción sin la integración real de PAM, bonos e identidad, persistencia y la aprobación de Compliance.

## Qué incluye

| Área | Capacidad |
|---|---|
| Perfil 360 | Proyección por eventos; cada campo crítico lleva fuente, versión y fecha; línea de tiempo; contactos enmascarados; explicación de por qué un jugador recibe o no marketing; etapa del recorrido del jugador (registro → baja), pendientes y próxima acción permitida |
| Ingesta | Validación de contratos, dedup por `(tenant, event_id)`, tolerancia a desorden, cola de errores, métricas por fuente, rechazo de tokens y secretos |
| Segmentos | Reglas AND/OR/NOT sobre catálogo de campos y eventos, exclusiones, resultado determinista por snapshot |
| Recorridos | Disparador, condición, espera, mensaje, recompensa y salida. Borrador → simulación → revisión → aprobación separada (autor ≠ aprobador) → publicación firmada e inmutable → ejecución con versión fijada → seguimiento (estados, versiones, supresiones con motivo, fallas) → pausa, reanudación o cierre con motivo. Pausa general |
| Políticas | Consentimiento por propósito y canal, juego responsable, KYC para incentivos, frecuencia, horario silencioso por zona horaria. Fail-closed si el estado JR falta o está desactualizado |
| Canales | In-app, email, web push, SMS, WhatsApp y Telegram (adaptadores simulados en la demo), plantillas ES/EN/PT, recibos con estado (solicitado, aceptado, entregado, fallido, incierto, suprimido, diferido) y razón, reintentos acotados e idempotentes |
| Retos y logros | Retos diarios, semanales y de temporada (individuales, secuenciales o de varios pasos) con aprobación por otra persona, inscripción voluntaria, progreso en tiempo real (SSE con reanudación), recompensas confirmadas por el servicio responsable, salvaguardas de juego responsable, logros con niveles y tarjetas compartibles con enlace opaco y revocable ([docs/GAMIFICACION.md](docs/GAMIFICACION.md)) |
| Regalos, torneos, clasificaciones y concursos | Regalos instantáneos con reclamación única; torneos con reglas fijadas, eventos tardíos, cierre conciliado y aprobación de resultados antes de pagar; clasificaciones con empates visibles, paginación, alias con permiso y opción de ocultarse; concursos con bases firmadas, descalificación motivada, sorteo verificable o jurado y aprobación de ganadores; impacto de cada reto con grupo de control y retención D7/D30 ([docs/GAMIFICACION.md](docs/GAMIFICACION.md)) |
| Ruta del jugador | Una etapa por jugador (registro → KYC → primer depósito → activación → hábito → fidelizado → en riesgo → inactivo → reactivado, con pausa por juego responsable y baja), acciones proactivas verificadas contra la política y cola de tareas para el equipo en el Control Tower ([docs/RUTA_DEL_JUGADOR.md](docs/RUTA_DEL_JUGADOR.md), evaluación en [docs/EVALUACION_INTEGRAL.md](docs/EVALUACION_INTEGRAL.md)) |
| Cola de fallas | Fallas de entrega por tenant, marca, recorrido, versión, paso, canal, motivo e intentos, con instrucciones. Reproceso individual con motivo y confirmación: concilia los inciertos antes de reenviar, revalida política y recorrido, conserva clave y versión, bloquea solicitudes simultáneas y deja historial |
| Persistencia | PostgreSQL con RLS: eventos, auditoría (una cadena por proceso), versiones de recorridos, instancias, recibos e historial de reprocesos. Web y worker separados; sobreviven a reinicios sin efectos duplicados ([docs/DATABASE.md](docs/DATABASE.md)) |
| Recompensas | Catálogo aprobado, presupuesto con reserva, clave de idempotencia, resultado incierto conciliado antes de reenviar, conciliación con el servicio de bonos |
| Fidelidad | Niveles por temporada, aviso único al cruzar el 50 % entre umbrales, libro append-only con reversos compensatorios, widget móvil |
| Control Tower 360° (ejecutivo) | Resumen ejecutivo con Business Health Score de 7 componentes (pesos visibles; un componente sin datos se excluye y no se toma como 0; tope en «Atención» si hay una alerta crítica de juego responsable sin revisar), diccionario de 27 KPI con 13 atributos y estado medido / muestra insuficiente / bloqueado, motor de oportunidades P1–P3 con supuestos explícitos y Action Center (asignar, estados, SLA, vencidas, nota obligatoria, KPI al resolver, auditoría, CSV). Vista por rol decidida en el servidor ([docs/AUDITORIA_CRM_360.md](docs/AUDITORIA_CRM_360.md)) |
| Del reporte a la acción | «Siguiente acción recomendada» en cada reporte (hallazgo, acción, fundamento, acceso directo según permisos, medición); seguimientos con contexto, responsable, vencimiento, resultado y vuelta al origen; campaña por segmento con vista previa sin efectos (audiencia, consentimientos, juego responsable, horario silencioso, conflictos); simulación del borrador en el lienzo con el camino resaltado; Perfil 360 con «qué pasó / en qué recorrido / qué se permite» y línea de tiempo unificada; recibo del canje para el jugador. Contexto (jugador, segmento, período, filtros) entre pantallas ([docs/usabilidad/MEJORA_UX.md](docs/usabilidad/MEJORA_UX.md)) |
| Adquisición y valor | En Control Tower: inversión, CTR, FTD %, CPA, costo por FTD, depósitos, GGR, NGR, retención D7/D30 y ROI por campaña, con embudo y enlace Marketing → CRM → Loyalty. Definiciones versionadas y visibles en el dashboard |
| Tendencia, payback y alertas | Gráfica diaria de inversión frente a NGR, payback por cohorte semanal con curvas por campaña y alertas de KPI con severidad, acción sugerida, reconocimiento auditado y umbrales configurables |
| Experimentos | Grupo de control estable por hash, reporte con denominador, ventana, costo, conversión observada e incremento estimado con IC 95 % |
| Auditoría | Registro append-only encadenado por hash, con datos sensibles redactados |
| Integración PAM | Conectores de solo lectura sobre una interfaz reemplazable (`PamSource`: cliente HTTP de SS1 o sandbox), IDs deterministas, suite de contrato común a todos los adaptadores y plan sandbox → piloto → activación gradual ([docs/PAM_INTEGRATION.md](docs/PAM_INTEGRATION.md)) |
| Copiloto IA | Herramientas tipadas `query_metric`, `preview_segment`, `validate_policy`, `simulate_journey` y `save_draft`. Tenant y rol salen de la sesión. Sin herramientas para enviar, publicar, otorgar premios ni cambiar restricciones. Bucle con Claude vía `@anthropic-ai/sdk` |

## Diseño

Sistema de diseño SS1: fondo `#062B3D`, CTA `#FFD21F` con texto `#062B3D`, acentos dorados `#F5B700`, texto `#F4F7E8`, teal `#087A78` y naranja `#FF7A1A`. Tema oscuro predeterminado y tema claro (`ss1-crm-theme-v1`). Menú lateral agrupado por área (Inicio, Jugadores, Campañas y recorridos, Gamificación, Inteligencia, Gobierno y cumplimiento), menú compacto, favoritos y búsqueda global con paleta de comandos (Ctrl/⌘ K) sobre pantallas, jugadores y acciones rápidas. El contraste pasa WCAG 2.2 AA (axe) en los dos temas, y a 390 px no hay desplazamiento horizontal. Tipografía Roboto incluida en el archivo. Los logos están en `public/brand/` y el build estático los incrusta. Capturas en `docs/screenshots/control-tower-360/`.

## Demo en línea

- **GitHub Pages:** https://merideck24.github.io/ss1-control-tower/ — versión estática que ejecuta el mismo dominio en el navegador con datos sintéticos (sin servidor). Se publica automáticamente desde `main` con `.github/workflows/crm-pages.yml`.
  - Datos reproducibles: la historia se genera con el reloj congelado en las 00:00 de hoy (hora de Bogotá), así todas las recargas del mismo día muestran las mismas cifras. Para fijar una fecha (por ejemplo en una presentación): `?fecha=2026-11-25`.
  - Autocontenida: tipografía Roboto incluida en el archivo (sin Google Fonts) y ningún pedido a otros orígenes. La página se pinta al instante y el segundo tenant se genera solo al elegirlo.
  - Los cambios (borradores, aprobaciones, acciones) se guardan en el navegador; «Restablecer demo» los borra.
- Generar localmente: `npm run build:static` → `dist/index.html`.

La demo estática no incluye el copiloto en lenguaje natural (requiere credenciales Anthropic en el servidor); las herramientas del copiloto sí funcionan.

## Ejecutar

Requiere Node.js ≥ 22.18 (ejecuta TypeScript de forma nativa).

```bash
cd crm-gamification
npm install
npm test          # 196 pruebas con PostgreSQL (DATABASE_URL); sin base se omiten las 11 de persistencia
npm run typecheck
npm start         # http://localhost:3000 — demo con datos sintéticos (auth de desarrollo)
npm run worker    # con DATABASE_URL: despierta esperas y diferidos (la web con CRM_ROLE=web)
npm run e2e       # pruebas de navegador (test/e2e); ver test/e2e/README.md
npm run pam:contract  # contrato con el PAM de SS1 (fixtures, o --live con el entorno autorizado)
npm run start:prod  # exige token del admin de SS1 (ver docs/INTEGRATION.md)
```

El backoffice tiene las pantallas Control Tower, Perfil 360, Segmentos, Constructor, Aprobación, Analítica, Fidelidad (móvil), Copiloto y Auditoría. Cambia de **rol** y **tenant** en la cabecera para probar permisos y aislamiento. Por ejemplo: crea un borrador como Analista, envíalo y apruébalo como Aprobador.

### Capturas

| Control Tower | Perfil 360 | Fidelidad (móvil) |
|---|---|---|
| ![Control Tower](docs/screenshots/1-control-tower.png) | ![Perfil 360](docs/screenshots/2-perfil-360.png) | ![Fidelidad](docs/screenshots/7-fidelidad-movil.png) |

Más en [docs/screenshots](docs/screenshots/): segmentos, constructor con simulación, analítica y copiloto.

### Copiloto con Claude

`POST /api/copilot/ask` usa el modelo `claude-opus-5-5` (configurable con `COPILOT_MODEL`) con respaldo ante rechazos del lado del servidor (`fallbacks: "default"`). Las credenciales se leen del entorno (`ANTHROPIC_API_KEY` o un perfil `ant auth login`). Sin credenciales, las herramientas siguen disponibles en `POST /api/copilot/tools/:name`.

## Estructura

```
src/
  domain/events.ts        contratos de eventos y validación
  ingestion/ingestor.ts   consumidor idempotente
  profile/projection.ts   perfil 360 con procedencia
  segments/               motor de segmentos
  policy/                 servicio de políticas (autoridad de bloqueo)
  journeys/               modelo, registro versionado, runtime y simulación
  channels/               plantillas, adaptadores y recibos
  rewards/                catálogo, presupuesto, otorgamiento y conciliación
  loyalty/                libro de fidelidad y progreso
  experiments/            grupos de control y reporte
  audit/                  auditoría encadenada y redacción
  copilot/                herramientas tipadas y agente Claude
  api/server.ts           API REST y estáticos
public/index.html         prototipo navegable del backoffice
contracts/                AsyncAPI de eventos
docs/                     plan, arquitectura, API y trazabilidad
test/                     pruebas por requisito
```

Estado, QA y cómo retomar: [CONTINUIDAD.md](CONTINUIDAD.md), [docs/CIERRE_FASES_1_2.md](docs/CIERRE_FASES_1_2.md) y [docs/QA_REPORT.md](docs/QA_REPORT.md).

Ver [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md), [docs/TRACEABILITY.md](docs/TRACEABILITY.md), [docs/ROADMAP.md](docs/ROADMAP.md) y el [contrato de datos con SS1](docs/SS1_DATA_CONTRACT.md).
