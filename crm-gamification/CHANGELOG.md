# Changelog · SS1 CRM & Control Tower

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
