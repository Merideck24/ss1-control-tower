# Mejora transversal de interfaz, recorridos y reportes · 7 de diciembre de 2026

**Rama:** `feature/control-tower-360`.
- **Línea base:** commit `9b117c2`, en [linea_base.json](linea_base.json).
- **Después:** commit `a4b359e` más este incremento, en [despues.json](despues.json).

**Recorrido que se mejoró:**
1. Reporte.
2. Segmento o Perfil 360.
3. Estrategia.
4. Campaña o recorrido.
5. Simulación.
6. Activación con permisos.
7. Seguimiento.
8. Medición y decisión.

**Datos:** todo lo de este documento se midió con la demo y **datos sintéticos**. Ningún dato real se reemplazó por uno simulado. Los dos tipos de datos sintéticos están marcados:
- los de la demo, en la propia interfaz;
- los que generan las pruebas, en el nombre de cada prueba.

## 1. Cómo se midió

**La sonda** (`scripts/ux-probe.mjs`) recorre nueve tareas en la interfaz con el mismo guion y los mismos datos, antes y después. Por cada tarea registra:
- si hay un camino directo;
- cuántas interacciones requiere;
- si se conserva el contexto;
- el tiempo de carga;
- los errores de JavaScript.

**Límite de la sonda:** mide la estructura de la interfaz, no la comprensión de una persona. Eso lo mide la prueba con operadores (§4), que sigue pendiente.

**Cambios a la sonda entre las dos mediciones.** Están registrados en `despues.json → probe_changes`. Ninguno relaja un criterio de éxito.

| Tarea | Cambio | Por qué |
|---|---|---|
| T3 | Crea un seguimiento sintético antes de medir | La demo arranca sin seguimientos, así que no había nada a lo que volver |
| T4 | Previsualiza el segmento antes de buscar el botón | El botón aparece con la vista previa, que es el camino real |
| T5 | Busca el asistente en Campañas | La línea base lo buscaba en el Constructor, donde no se construyó |
| T9 | Canjea con monedas sintéticas y busca el progreso en toda la vista | Antes buscaba el recibo sin canjear y solo dentro del hub |

| # | Tarea | Antes | Después |
|---|---|---|---|
| T1 | Desde un reporte, preparar la acción recomendada con el contexto | No disponible | 1 interacción, contexto conservado |
| T2 | Desde Perfil 360, crear un seguimiento | No disponible | 3 interacciones, jugador precargado |
| T3 | Encontrar y resolver un seguimiento, volviendo a su origen | No disponible | 2 interacciones, enlace al origen |
| T4 | Desde un segmento, iniciar una campaña con la audiencia precargada | No disponible | 2 interacciones, audiencia en la URL |
| T5 | Campaña guiada con vista previa antes de activar | No disponible | 6 pasos con vista previa |
| T6 | Simular y ver el camino y el motivo de cada rama | Disponible: la simulación ya existía | Disponible; ahora el camino se resalta y cada paso se explica |
| T7 | Editar un recorrido desde una lista accesible por teclado | No disponible | Disponible |
| T8 | Perfil 360: qué pasó, en qué recorrido está y qué se permite | No disponible | Disponible, con línea de tiempo filtrable |
| T9 | Jugador: progreso de misión, lo que falta y recibo de canje | No disponible | 2 interacciones |
| — | Errores de JavaScript | 0 | 0 |

**Resultado:** 1 de 9 tareas con camino directo antes, 9 de 9 después.

## 2. Por módulo

En cada módulo: la tarea mejorada, el antes y el después, la evidencia de QA, la brecha competitiva que queda y la nota.

### 2.1 Seguimientos (UX-1)

**Tarea mejorada:** crear un seguimiento desde donde surge la necesidad (reporte, perfil, evento, segmento, falla), con:
- responsable;
- vencimiento;
- estado;
- resultado.

También encontrar los pendientes y volver al origen.

**Antes y después:**
- **Antes:** no existían. T2 y T3 no estaban disponibles.
- **Después:** al guardar, la pantalla muestra el registro con las acciones que permite el rol. Si hay un error, lo escrito se conserva.

**Evidencia:**
- `test/followups.test.ts`.
- `test/e2e/stack/followups.spec.ts` contra PostgreSQL:
  - respuesta perdida;
  - reintento sin duplicar;
  - persistencia tras recargar;
  - resolución que exige el resultado.
- `test/e2e/demo/workspace_player.spec.ts`: seguimiento desde un evento de la línea de tiempo.

**Brecha que queda:**
- No hay avisos al responsable por correo o Slack.
- No hay asignación por equipos.

### 2.2 Siguiente acción recomendada (UX-2)

**Tarea mejorada:** cada reporte cierra con un bloque «Siguiente acción recomendada»:
- **Hallazgo:** qué muestran los datos.
- **Acción:** qué hacer.
- **Fundamento:** por qué.
- **Acceso directo:** a la pantalla donde se hace, con el contexto.
- **Medición:** cómo saber si funcionó.

Dos reglas:
- Si los datos no distinguen la causa, el bloque no la atribuye.
- Si los datos no alcanzan, la acción es verificar la fuente o ampliar el período.

**Antes y después:** T1 pasa de no disponible a 1 interacción.

**Evidencia:**
- `test/next_action.test.ts`.
- La sonda T1.
- `campaign_flow.spec.ts`: el enlace del ranking abre la campaña guiada.

**Brecha que queda:** las recomendaciones salen de reglas. No hay una NBA aprendida (fila 10 de la matriz), que necesita datos reales.

### 2.3 Campaña guiada (UX-3)

**Tarea mejorada:** crear una campaña en seis pasos:
1. Objetivo.
2. Audiencia.
3. Canal.
4. Mensaje.
5. Calendario.
6. Medición.

El borrador se retoma desde la lista de borradores. Antes de activar, una vista previa muestra:
- la audiencia;
- las exclusiones, con su motivo;
- los consentimientos;
- el horario silencioso;
- los topes de frecuencia;
- los conflictos con otros recorridos activos.

La campaña se construye como recorrido en borrador y se envía a aprobación. Quien la crea no la publica.

**Antes y después:** T4 y T5 pasan de no disponibles a disponibles.

**Evidencia:**
- `test/campaigns.test.ts`.
- `test/e2e/demo/campaign_flow.spec.ts`.
- `test/e2e/stack/campaigns.spec.ts`: el borrador sobrevive a la recarga.

**Brecha que queda:**
- No hay calendario de marketing con presupuesto ni pronóstico del impacto.
- Los envíos siguen sin proveedores reales (fila 13).

### 2.4 Editor de recorridos (UX-4)

**Tarea mejorada:** el editor muestra los bloques con sus ramas rotuladas. El inspector explica, por bloque, sus entradas, su efecto y su siguiente paso. Además hay:
- lista accesible por teclado con búsqueda;
- plantillas editables;
- simulación del borrador con un perfil de prueba, con el camino resaltado en el lienzo y en la lista, y cada rama, espera y supresión explicada;
- el bloque que impide publicar, señalado y corregible desde el inspector.

El borrador, la versión publicada y las instancias se muestran por separado. Editar no cambia las instancias que ya empezaron.

**Antes y después:**
- T6 ya estaba disponible; ahora explica cada paso.
- T7 pasa a disponible.

**Evidencia:**
- `test/journey_explain.test.ts`.
- `test/e2e/demo/journey_editor.spec.ts`, con axe.

**Brecha que queda:**
- Las conexiones se editan en el inspector, no arrastrando en el lienzo.
- No hay deshacer ni comentarios colaborativos.

### 2.5 Perfil 360 como espacio de trabajo (UX-5)

**Tarea mejorada:** la primera vista responde tres preguntas:
- qué pasó;
- en qué recorrido está el jugador;
- qué acción se permite ahora.

Las restricciones de juego responsable y de consentimiento aparecen **antes** de cualquier acción de marketing, y los datos que faltan se explican.

La línea de tiempo une PAM, CRM y gamificación:
- se filtra por origen;
- cada evento muestra su fuente y su referencia;
- indica la última actualización de cada origen;
- el detalle de un evento crea un seguimiento con ese evento como origen.

**Antes y después:** T8 pasa de no disponible a disponible.

**Evidencia:**
- `test/player_workspace.test.ts`.
- `test/e2e/demo/workspace_player.spec.ts`:
  - restricción de juego responsable primero;
  - filtro PAM;
  - detalle de un evento;
  - seguimiento desde ese evento;
  - axe;
  - 390 px.

**Brecha que queda:**
- La línea de tiempo trae los 200 eventos más recientes y muestra 60.
- No hay paginación en el servidor ni búsqueda por texto.
- Los datos de soporte dependen de SS1.

### 2.6 Experiencia del jugador (UX-5)

**Tarea mejorada:** el jugador ve su progreso y su recibo:
- **Progreso de misión:** cuánto le falta y hasta cuándo, con el texto «Es opcional: juega solo si quieres».
- **Progreso en vivo:** llega por el canal del jugador, sin recargar.
- **Recibo de canje:** aparece solo cuando el servidor lo registró. Incluye:
  - el artículo;
  - el precio;
  - el estado;
  - la fecha;
  - la referencia;
  - el saldo.
- **Reintento:** si la respuesta se pierde, el botón pasa a «Reintentar canje» y usa la misma clave. No hay doble cobro.
- **Animación:** solo marca el cambio real, una vez, y se desactiva con movimiento reducido.

**Corrección en el camino:** una misión sin una marca válida ya no se puede guardar. Antes se guardaba y no llegaba a ningún jugador.

**Antes y después:** T9 pasa de no disponible a disponible.

**Evidencia:**
- `test/gamification.test.ts`: marca obligatoria y progreso en vivo sin duplicar con el mismo evento.
- `test/e2e/demo/workspace_player.spec.ts`: misión asignada por el operador, progreso en vivo, completada y recibo.
- `test/e2e/stack/redemption.spec.ts` contra PostgreSQL:
  - respuesta perdida;
  - un solo canje;
  - persistencia en `gamification_progress`;
  - «Mis canjes» tras recargar.

**Brecha que queda:** sin cambios. Faltan lo social (fila 24) y los jackpots (fila 23), según la decisión de SS1.

### 2.7 Gráficas y reportes (UX-6)

**Tarea mejorada:** cada gráfica del Control Tower muestra su **unidad**, su **período** y su **base de comparación**, y da acceso a sus valores en una tabla.

**Detalle de un punto:**
- se abre con el ratón, o con flechas y Enter;
- muestra cada serie y la diferencia frente al punto anterior;
- conserva los filtros en la URL, también tras recargar.

El período del Control Tower viaja en la URL. Antes se perdía al recargar.

**Estados de los datos:**

| Estado | Qué muestra |
|---|---|
| Vacío | No dibuja una línea en cero y propone verificar la fuente o ampliar el período |
| Parcial | Aviso y último tramo punteado |
| Tardío | Aviso con las horas de retraso |
| Gran volumen | Tabla con los últimos 120 puntos y descarga CSV de todos |

**Corrección en el camino:** contraste insuficiente del ROI negativo en la fila «Total». Solo aparecía con el período de 30 días.

**Evidencia:** `test/e2e/demo/charts.spec.ts`. Los estados se prueban con datos sintéticos generados en la prueba. También cubre:
- axe;
- 390 px;
- movimiento reducido, sin animaciones activas.

**Brecha que queda:**
- No se superpone el período anterior en la misma gráfica.
- La retención por cohorte mensual está en tabla, no en gráfica.

## 3. Notas: sin cambios, y por qué

Las notas de la [matriz de 35 capacidades](../MATRIZ_35.md) **no cambian** con este incremento:
- La matriz puntúa la **presencia y profundidad de capacidades** frente a fuentes públicas de los referentes. Este incremento mejora sobre todo la **facilidad y la continuidad** del trabajo del operador: la sonda pasa de 1 de 9 a 9 de 9.
- Subir una nota por facilidad de uso exige evidencia con personas. La regla de la matriz es «solo con una prueba que pasa antes de declararla», y la prueba con operadores (§4) sigue en 0 de 5.
- Dos capacidades nuevas podrían justificar décimas en el futuro, una vez validadas con operadores:
  - la campaña guiada (módulo C, ya en 8,0);
  - la línea de tiempo unificada (módulo A, 7,3).

  Se revisan cuando haya resultados de la sesión.

## 4. Prueba con 5 operadores de SS1: pendiente

El protocolo está en [docs/usabilidad/GUION.md](../../usabilidad/GUION.md), §9: ronda 2, tareas T10 a T18 (las mismas de la sonda). **Estado: 0 de 5 sesiones; faltan los participantes.**

La prueba automática no reemplaza la sesión. Solo comprueba que cada tarea tiene solución en la demo.

## 5. Cómo reproducir

```bash
npm run build:static
```

```bash
GIT_COMMIT=$(git rev-parse --short HEAD) node scripts/ux-probe.mjs docs/360/ux/despues.json
```

```bash
npx playwright test --project=demo --trace off
```

```bash
E2E_DATABASE_URL=postgres://… npx playwright test --project=stack --trace off
```

**Resultado en este incremento:**
- 294 pruebas unitarias.
- 43 pruebas e2e pasan (demo y PostgreSQL).
- 2 se omiten a propósito: el reproceso de la cola de fallas se difiere en horario silencioso de Bogotá, que es lo correcto.
- Lint y typecheck limpios.
