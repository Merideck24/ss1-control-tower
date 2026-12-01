# Notas de versión · Control Tower 360°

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
