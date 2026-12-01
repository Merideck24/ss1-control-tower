# Notas de versión · Control Tower 360°

## 360-F1a.1 · 1 de diciembre de 2026 (rama `feature/control-tower-360`)

Completa flujos que existían en la API pero no en la interfaz, y mejora la experiencia del jugador. Solo agrega: nada se quitó.

**Backoffice:**
- **Nueva pestaña Temporada:** niveles del pase, reglas, quién tiene cada medalla y ruletas con probabilidad esperada frente a la observada, más rotación de la semilla.
- **Gamificación:** nuevos formularios para crear torneos, artículos de la tienda, predicciones y ruletas de premios (hasta 8 porciones). También permite verificar un giro con la semilla revelada y conciliar bonos con respuesta incierta. Los torneos se pueden activar, aprobar y reconstruir desde la tabla.
- **Integraciones:** llaves de servicio con alcances. Una llave nueva se muestra una sola vez y trae botón de copiar; las llaves se pueden revocar. Hay catálogo de disparadores y sincronización con SS1.
- **Perfil 360:** ajuste de monedas con motivo, que queda en la auditoría.
- **Regalos:** botón «Ver destinatarios».
- **Control Tower:** definición de cada etapa de la ruta.

**Centro de juego del jugador** (es, en, pt):
- **«Mi recorrido»:** explica la etapa del jugador y su siguiente paso.
- **«Preferencias y protección»:**
  - reducir animaciones (aplica a la ruleta y a los efectos);
  - desactivar lo social (oculta al jugador de las clasificaciones y quita los botones de compartir);
  - avisos de gamificación;
  - texto de juego responsable.
- **«Ayuda»:** preguntas frecuentes sobre el XP, el pase, los boletos (no se compran) y las probabilidades de la ruleta.

**API:**
- `POST /api/gamification/minigames`, con validación: devuelve 422 si falta la forma, sobran porciones, hay ids duplicados o no hay una porción sin premio.
- `POST /api/players/:id/experience-preferences`.
- `GET /api/players/:id/hub` ahora trae `preferences`, `gamification_opt_out` y `stage`.
- `GET /api/integration/service-keys` ahora trae los alcances válidos.
- En total, 145 operaciones.

**Pruebas:**
- 241 unitarias y de integración, más 2 nuevas.
- 18 de navegador en la demo. Es nueva `backoffice_forms.spec.ts` y `hub.spec.ts` amplía sus comprobaciones con preferencias y ayuda.
- Todas las pruebas de servidor en verde, con axe y 390 px.

**Pendiente:** la moderación de contenido sigue solo por API.

## 360-F1a · 1 de diciembre de 2026 (rama `feature/control-tower-360`)

Primera entrega del Control Tower 360°. Solo agrega: ninguna funcionalidad anterior cambia ni se quita.

**Nuevo:**
- **Flujo de eventos canónicos.**
  - **Qué publica:** los 26 eventos mínimos del prompt, con sobre único (`event_id`, `tenant_id`, `brand_id`, `customer_id`, `event_type`, `timestamp`, `source`, `correlation_id`, `schema_version`, `payload`), en `crm.events.canonical.<tenant>`.
  - **De dónde salen:** se derivan de la ingesta, la auditoría, los libros y los servicios.
  - **Garantías:** idempotentes por origen y sin datos personales.
  - **Consulta:** `GET /api/events/catalog` y `GET /api/events/canonical`, más una tarjeta en el Control Tower.
- **5 tipos de evento de entrada:**
  - `player.login`;
  - `player.preference.updated`;
  - `player.limit.updated`, solo informativo;
  - `support.ticket.created` y `support.ticket.resolved`, con satisfacción.

  Los tickets alimentan el perfil y Player DNA.
- **Player DNA** (`GET /api/players/:id/dna` y sección en Perfil 360):
  - **Qué muestra:** rasgos explicables, identidad, consentimiento y canales, ruta, gamificación, saldos separados, recompensas, campañas, soporte, decisiones automáticas con regla y versión, y eventos.
  - **Acceso por sección:** la protección se ve completa solo con `rg.monitor`; las finanzas, con `analytics.read`; la auditoría, con `audit.read`.
- **Contrato AsyncAPI** ampliado: 7 mensajes de entrada más el canal canónico, con prueba de deriva.

**Corregido:** A-1, A-2 y A-3 de la auditoría.

**Pruebas:** 239 unitarias y de integración (+3 archivos) y 17 de navegador en la demo, con nuevas comprobaciones de Player DNA y del flujo.

**Pendiente de decisión:** C-1 a C-8 ([CONFLICTOS.md](CONFLICTOS.md)).
