# Changelog · SS1 CRM & Control Tower

## 2026-12-07 · Del reporte a la acción (interfaz, recorridos y reportes)

Detalle, métricas antes/después y brechas en [docs/usabilidad/MEJORA_UX.md](docs/usabilidad/MEJORA_UX.md).

### Nuevo
- **Siguiente acción recomendada** en Control Tower, KPIs, Analítica, Gamificación, Cola de fallas y Segmentos. Tiene cinco partes: hallazgo con referencia, acción (quién y dónde), fundamento y limitaciones, acceso directo según permisos, y medición. Con datos insuficientes recomienda verificar la fuente o ampliar el período (`GET|POST /recommendations`).
- **Seguimientos con contexto**: desde el Perfil 360, un evento, un segmento o un reporte. Tienen responsable, vencimiento, prioridad, resultado registrado y «Ver origen». Validan junto al campo, conservan los datos ante un error y un reintento no los duplica (`Idempotency-Key`). `GET /actions?player=&source=`.
- **Campaña por segmento**: asistente de 6 pasos con borrador que se retoma. La vista previa sin efectos muestra audiencia, consentimientos, juego responsable, horario silencioso, calendario y conflictos (`POST /campaigns/preview`).
- **Constructor**:
  - plantillas;
  - lista de pasos por teclado con búsqueda;
  - inspector Recibe / Hace / Después;
  - simulación del borrador con el camino resaltado y explicado, y «Ir al paso» del bloque que bloquea (`POST /journeys/simulate-draft`);
  - aviso borrador / versión publicada.
- **Perfil 360**: cabecera «¿Qué pasó? · ¿En qué recorrido está? · ¿Qué acción está permitida ahora?», restricciones antes del marketing, datos faltantes explicados, y línea de tiempo unificada (PAM, CRM y gamificación) filtrable, con acción por evento.
- **Embudo de misiones** con unidad, período, base de comparación, tabla de valores y acceso a la misión.
- **Jugador**: «Te falta…» por misión y «Mis canjes» con recibo. La confirmación aparece solo tras la respuesta registrada y respeta `prefers-reduced-motion`.
- **Contexto entre pantallas**: barra «Viene de…» con «Volver».
- Pruebas: e2e `demo/flujos_ux` (6), `demo/a11y_ux` (4) y `stack/flujos_ux` (2); `test/followups_recommendations.test.ts` (7). Scripts `scripts/ux-tasks.cjs` y `scripts/ux-perf.cjs`.

### Corregido
- Contraste de la confirmación del canje y del texto de las recomendaciones.
- La diferencia entre tasas se expresa en puntos porcentuales.
- Plural «1 día» en la simulación.

### Conocido
- Control Tower tarda un 22 % más en quedar completo (la recomendación recalcula el resumen).
- Los seguimientos y el registro de canjes (recibos) viven en memoria del proceso web; las monedas ya son durables.
- Las sesiones con 5 operadores están pendientes.

## 2026-12-07 · Control Tower 360°

### Nuevo
- **Resumen ejecutivo** en Control Tower. Business Health Score de 7 componentes con pesos visibles: un componente sin datos se excluye y no cuenta como 0, y una alerta crítica de juego responsable sin revisar limita la calificación a «Atención». Cada KPI muestra comparación con el periodo anterior, objetivo, confianza y responsable, con enlace al detalle.
- **Diccionario de KPI** (27 indicadores, 13 atributos, estado medido / muestra insuficiente / bloqueado) en pantalla y en `GET /kpis/dictionary` (también CSV).
- **Motor de oportunidades** P1–P3 desde alertas, reasignación de presupuesto con supuesto explícito y calidad de datos (`GET /opportunities`).
- **Action Center**: acciones creadas desde una alerta u oportunidad, asignación, flujo de estados con nota obligatoria, SLA por severidad, vencidas, KPI al resolver, auditoría y CSV (`/actions`).
- **Vista por rol** decidida en el servidor: soporte no ve finanzas; el oficial de juego responsable ve cumplimiento primero.
- **Sistema de diseño SS1** con colores de marca, tema oscuro y tema claro, menú agrupado y compacto, favoritos, y búsqueda global y paleta de comandos (Ctrl/⌘ K).
- Permisos `executive.read`, `actions.read` y `actions.manage`; alcance `analytics:read` para llaves de servicio; 6 operaciones nuevas en OpenAPI (144 en total) y cliente del admin regenerado.

### Corregido
- Desborde horizontal a 390 px; contraste AA del texto de error, del texto atenuado en hover, del chip DEMO en tema claro y de los botones ghost en hover.
- Error de JavaScript al salir de *Fidelidad* mientras cargaba.
- Plurales en los contadores del resumen.

### Sigue bloqueado
- Integración con la API y el admin de SS1 (401 / 2FA, sin credencial de solo lectura).
- KPI de payback en días, CSAT, SLA de soporte y fraude, por falta de fuente; inteligencia por juego, por falta de feed.
