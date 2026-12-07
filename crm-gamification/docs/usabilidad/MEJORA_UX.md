# Mejora transversal de interfaz, recorridos y reportes (2026-12-07)

Recorrido objetivo: **reporte → segmento o Perfil 360 → estrategia → campaña o flujo → simular → activar con permisos → seguimiento → medir → siguiente acción.**

Rama `claude/ux-recorridos-1796603315`, sobre `claude/control-tower-360-1796603026`. Datos 100 % sintéticos (demo). Nada se conectó a SS1 ni al PAM, y el CRM no escribe en el PAM.

## 1. Cómo se midió

Hubo dos medidas, ambas automáticas y repetibles en la misma máquina. Ninguna reemplaza las sesiones con operadores (§5).

- **Tareas** (`scripts/ux-tasks.cjs`). Un «operador» de Playwright conoce el objetivo pero no la interfaz:
  - busca la acción por su texto visible y solo usa lo que la pantalla ofrece;
  - registra si completó la tarea sin ayuda, los pasos, el tiempo, los errores vistos y si la pantalla de destino ya traía el contexto de origen.
  - La línea base se tomó **antes** de tocar la interfaz: `metricas/linea_base.json` y capturas `antes-*`.
  - La repetición: `metricas/despues.json` y capturas `despues-*`.
- **Carga y fluidez** (`scripts/ux-perf.cjs`). Para cada pantalla mide:
  - el tiempo desde el clic hasta que no queda nada «Cargando…» ni «Calculando…»;
  - las tareas largas del hilo principal;
  - el peor salto entre cuadros.
  - Es la mediana de 5 repeticiones, sobre el build anterior (commit `20e4b9a`) y sobre el actual.
  - Es tiempo del navegador sobre la demo estática (el «servidor» corre en la página), no capacidad del backend.

### Resultado de las tareas

| Tarea | Antes | Después |
|---|---|---|
| T1 Crear seguimiento desde Perfil 360 | ✗ No existía: los seguimientos solo nacían de alertas u oportunidades | ✓ 5 pasos · 1,5 s · el jugador llega precargado |
| T2 Iniciar campaña desde un segmento | ✗ No había campañas por segmento; el Constructor no recibía el segmento | ✓ 12 pasos (6 son los pasos del asistente) · 3,7 s · vista previa y borrador guardado |
| T3 Construir y simular un recorrido | ✗ Solo se simulaban recorridos guardados; el lienzo no resaltaba el camino | ✓ 3 pasos · 1,9 s · camino resaltado en el lienzo |
| T4 Interpretar el Perfil 360 | ✗ La primera vista no decía «qué pasó» | ✓ Las tres preguntas en la primera pantalla |
| T5 Resolver un seguimiento | ✓ 10 pasos · 3,9 s · sin vínculo al origen | ✓ 9 pasos · 2,9 s · «Ver origen» y resultado registrado |
| T6 Actuar desde un reporte | ✗ El reporte no proponía ninguna acción | ✓ 3 pasos · 1,2 s · seguimiento con el contexto del reporte |
| T7 Jugador: misión → canje → recibo (390 px) | ✗ Sin recibo | ✓ 3 pasos · 1,0 s · recibo con número, estado y fecha |
| **Total** | **1/7 sin ayuda · contexto conservado en 2** | **7/7 sin ayuda · contexto conservado en 7 · 0 errores** |

Los tiempos solo se comparan donde la tarea existía antes (T5). En las demás, el «antes» es el tiempo hasta descubrir que no había camino.

Tres ajustes del guion, hechos para no medir artefactos y documentados en el script:

- En T5 y T7 ya no se cierra con un clic un panel que llega abierto. El seguimiento llega abierto desde el acceso directo, y el recibo se muestra al confirmar el canje.
- En T6 cuenta como contexto el formulario de seguimiento con el contexto precargado, además de la barra de contexto.

### Carga y fluidez (mediana de 5)

| Pantalla | Antes: ms · tareas largas · peor salto | Después |
|---|---|---|
| Control Tower | 972 · 4 · 383 ms | **1 186 · 5 · 517 ms** |
| Analítica | 223 · 1 · 183 ms | 263 · 1 · 183 ms |
| Gamificación (embudo nuevo) | 29 · 0 · 17 ms | 41 · 0 · 17 ms |
| Perfil 360 (abrir un jugador) | 186 · 1 · 83 ms | 208 · 1 · 83 ms |
| Constructor | 38 · 0 · 17 ms | 42 · 0 · 17 ms |
| Fidelidad (jugador) | 177 · 1 · 117 ms | 184 · 1 · 100 ms |

**Regresión que queda abierta: Control Tower.** Tarda 22 % más en quedar completa porque su recomendación vuelve a calcular el resumen ejecutivo.

- Se mitigó con dos cambios:
  - se quitó una llamada redundante a `/opportunities`, que había llevado el tiempo a 1 317 ms;
  - la recomendación se pide después de pintar la vista, así que el resumen se ve antes.
- La solución de fondo es reutilizar el resumen ya calculado. Está en §6.

El resto de las diferencias quedan dentro de unas decenas de ms. La animación del canje y del camino simulado solo usa `transform`, así que no alarga los cuadros.

## 2. Por módulo: qué tarea mejoró, antes y después, QA, brecha que queda

### 2.1 Siguiente acción recomendada (todos los reportes)

- **Tarea.** El reporte dice qué hacer, quién lo hace y desde dónde, y lleva hasta allí con el contexto.
- **Antes.** Los reportes mostraban cifras sin una acción. La única acción posible era «Convertir en acción» en el Control Tower.
- **Después.**
  - Hay un bloque en Control Tower, Diccionario de KPIs, Analítica, Gamificación, Cola de fallas y Segmentos (tras la vista previa).
  - Cada bloque tiene cinco partes:
    1. **Hallazgo**: qué cambió, cuánto y frente a qué referencia.
    2. **Acción**: quién puede hacerla y en qué pantalla.
    3. **Fundamento**: datos y limitaciones.
    4. **Acceso directo** respetando permisos. Si el rol no puede, se dice quién puede.
    5. **Medición**: KPI, plazo y cómo volver.
  - Con pocos datos (menos de 30 participantes, menos de 20 envíos o una audiencia menor de 50), la recomendación es **verificar la fuente o ampliar el período**, nunca actuar.
  - No se atribuyen causas que los datos no distinguen. Ejemplo en misiones: «los datos no distinguen si la caída viene de la dificultad de la meta, de la comunicación o de la entrega».
  - Nunca se proponen incentivos a jugadores con restricción de juego responsable.
- **API.** `GET|POST /recommendations` en `src/analytics/recommendations.ts`.
- **QA.**
  - `test/followups_recommendations.test.ts`: cinco partes por reporte, datos insuficientes, permisos, 403 y 422, y diferencias en puntos porcentuales.
  - e2e demo `flujos_ux` «Reporte → seguimiento…».
  - e2e stack `flujos_ux` «Analítica → …».
- **Brecha.**
  - Las reglas son heurísticas declaradas, no un modelo.
  - Su acierto todavía no se mide contra los seguimientos resueltos.
  - No hay recomendación en Clasificaciones, Concursos ni Auditoría.

### 2.2 Seguimientos (Centro de acciones)

- **Tarea.** Crear un seguimiento donde aparece la necesidad (perfil, evento, segmento, reporte), encontrarlo pendiente y resolverlo con su resultado.
- **Antes.** Solo nacían de una alerta u oportunidad. No guardaban jugador ni contexto, no tenían resultado ni vínculo al origen.
- **Después.**
  - El formulario pide lo indispensable primero (qué hacer, con un ejemplo, y el responsable, que por defecto es quien lo crea).
  - Valida junto al campo con `aria-invalid` y conserva lo escrito ante un error.
  - Usa una `Idempotency-Key` por apertura, así que un reintento no duplica.
  - Al guardar muestra el registro creado y lo que el rol puede hacer después.
  - En el Centro de acciones:
    - cada seguimiento muestra su tipo de origen, el jugador y el vencimiento;
    - «Nuevo seguimiento»;
    - «Ver origen» vuelve al jugador, recorrido o reporte con su contexto;
    - el resultado queda registrado al resolver.
  - El CSV incluye origen, jugador, vencimiento y resultado.
- **QA.**
  - Pruebas unitarias del ciclo: validación por campo, idempotencia, filtro por jugador, aislamiento por tenant, vencidas, auditoría y CSV.
  - e2e demo: el error junto al campo conserva los datos; respuesta perdida → «Reintentar» → «ya existía (no se duplicó)» y 1 solo registro; persiste tras recargar.
  - e2e stack: lo mismo con `page.route` cortando la respuesta real, sobre PostgreSQL.
- **Brecha.**
  - El Centro de acciones vive en la memoria del proceso web. Persiste al recargar, no al reiniciar el servidor; ya estaba en AUDITORIA §2, módulo 16.
  - No hay aviso de vencimiento por correo, porque sería comunicación externa y requiere aprobación.

### 2.3 Campaña por segmento (asistente)

- **Tarea.** Del segmento a un borrador de campaña revisado antes de activar.
- **Antes.** Segmentos terminaba en la vista previa. El Constructor solo iniciaba recorridos por evento.
- **Después.**
  - «Crear campaña con este segmento» abre un asistente de 6 pasos: objetivo, audiencia, canal, mensaje, calendario y medición.
  - El segmento llega precargado y se puede volver a Segmentos a editarlo.
  - La **vista previa antes de activar** (`POST /campaigns/preview`) muestra:
    - la audiencia estimada;
    - quiénes recibirían hoy;
    - los diferidos por horario silencioso;
    - los excluidos por política, con motivo: sin consentimiento o juego responsable;
    - los excluidos por el segmento;
    - el horario silencioso por mercado;
    - el calendario;
    - los conflictos con otros recorridos y con los topes de frecuencia.
  - Es una simulación sin efectos (`dry_run`): no deja alertas ni auditoría.
  - «Guardar borrador» crea un recorrido versionado en borrador y guarda el asistente para retomarlo, incluso tras recargar.
  - Activar sigue exigiendo aprobación de otra persona.
- **QA.**
  - Prueba de API de la vista previa: sin alertas, sin auditoría, calendario validado, soporte recibe 403.
  - e2e demo «Segmento → campaña»: validación del nombre, vista previa, borrador y retomar tras recargar.
  - axe en ambos temas y a 390 px.
- **Brecha.**
  - El calendario no programa el envío: la activación es manual tras la aprobación y el cierre en la fecha final también.
  - No hay variantes A/B dentro del asistente; se hacen en el lienzo.

### 2.4 Constructor de recorridos

- **Tarea.** Construir desde una plantilla, entender cada bloque, simular el **borrador** con un perfil de prueba y corregir lo que bloquea.
- **Antes.**
  - Ya existían el lienzo, la revisión en vivo, las ramas etiquetadas y la aprobación separada.
  - Solo se simulaban recorridos guardados, y el resultado no se veía en el lienzo.
- **Después.**
  - Tres plantillas editables: bienvenida con verificación, primer depósito y reactivación.
  - El inspector dice qué **recibe** el bloque, qué **hace** y qué pasa **después**, con la regla de cada rama.
  - **Lista de pasos** accesible por teclado, con búsqueda para localizar un paso en flujos largos.
  - **Simular borrador** (`POST /journeys/simulate-draft`, sin guardar ni auditar):
    - resalta el camino en el lienzo;
    - explica cada condición (regla y rama), espera, mensaje (permitido, suprimido y por qué) y grupo de control.
  - Si algo bloquea, señala el bloque exacto con «Ir al paso», que lo selecciona para corregirlo ahí mismo.
  - Un aviso separa el **borrador** de la **versión publicada** y sus instancias. Guardar crea una versión nueva y las instancias en curso siguen con la suya; eso ya lo garantizaba el runtime, CRM-03.
- **QA.**
  - Prueba de API: camino c1→w1→m1, explicaciones, sin auditoría, sin guardar, bloque que bloquea, 403.
  - e2e demo «Constructor»: plantilla, búsqueda en la lista, Enter → inspector, simulación con camino resaltado, paso nuevo sin conectar → «Ir al paso».
  - e2e stack: la simulación no aparece en la auditoría.
- **Brecha.**
  - No hay deshacer/rehacer en el lienzo.
  - No hay minimapa para flujos muy grandes; la búsqueda lo suple en parte.

### 2.5 Perfil 360 como espacio de trabajo

- **Tarea.** Saber en segundos qué pasó, en qué recorrido está el jugador y qué se puede hacer ahora, y actuar desde un evento.
- **Antes.**
  - El estado y la próxima acción ya existían.
  - La línea de tiempo solo tenía eventos del PAM, sin filtros ni acciones.
  - «Qué pasó» no estaba arriba.
- **Después.**
  - Cabecera con **¿Qué pasó?** (los 3 últimos eventos con fuente), **¿En qué recorrido está?** y **¿Qué acción está permitida ahora?**.
  - Antes de cualquier marketing muestra las restricciones de juego responsable, los canales permitidos y los incentivos.
  - Si falta un dato (estado JR, consentimientos, email, KYC), dice cuál y qué implica.
  - **Línea de tiempo unificada**, filtrable por PAM, campañas, contactos, misiones, recompensas y seguimientos, con fuente y fecha de actualización.
  - Cada evento se abre y ofrece la acción pertinente con el contexto: crear un seguimiento del evento, ver el recorrido en el paso actual, ver la misión o abrir el seguimiento.
- **QA.**
  - e2e demo y stack: tres preguntas visibles, filtro de la línea de tiempo, seguimiento que aparece en la línea de tiempo.
  - e2e `p360` y `route` sin cambios: 17/17.
  - axe.
- **Brecha.**
  - Los eventos de misiones «en curso» no tienen fecha propia: se fechan en la consulta, y la fila lo dice.
  - No hay notas libres del agente fuera de los seguimientos.

### 2.6 Gráficas y jugador

- **Tarea (operador).** Ver dónde cae el embudo de misiones y llegar a la misión.
- **Tarea (jugador).** Saber cuánto falta, canjear y encontrar el recibo.
- **Antes.**
  - Las misiones eran una tabla sin comparación.
  - El jugador no tenía recibo: solo «Canjes: X (entregado)».
- **Después.**
  - **Embudo de misiones**:
    - unidad, período y base de comparación declarados (media ponderada);
    - las barras son botones que llevan a la fila de la misión;
    - las misiones por debajo de la media se marcan en ámbar y además con texto;
    - «n < 30» se marca como no concluyente;
    - tabla de valores con la diferencia en puntos porcentuales;
    - un estado vacío que explica por qué no hay embudo.
  - **Jugador**:
    - «Te falta X» por misión, con su fecha de fin, y el estado de la recompensa cuando se completa;
    - «Mis canjes», con recibo de número, artículo, monedas, estado (y motivo si hubo reembolso) y fecha;
    - la confirmación aparece **solo después** de la respuesta registrada.
  - La animación es breve, de escala, y se desactiva con `prefers-reduced-motion`; el texto «Canje confirmado y registrado» lleva el mismo significado.
  - El reintento usa la misma clave, así que no hay doble cobro.
  - Nada empuja a jugar, depositar ni recuperar pérdidas.
- **QA.** e2e demo «misión → canje → recibo» con movimiento normal y reducido:
  - respuesta perdida → «Reintentar canje» → un solo canje;
  - el recibo sigue tras recargar;
  - axe en el widget.
- **Brecha.**
  - Series temporales y cohortes con profundización que conserve filtros: el Control Tower ya tenía la tendencia diaria y las cohortes semanales de adquisición, pero no se añadió profundización nueva.
  - No hay un diagrama de recorrido con volumen por rama (tipo Sankey).
  - El movimiento de monedas del canje es durable (`coin_ledger`, ref `redeem:<request_id>`, migración 004), pero el registro del canje que alimenta el recibo vive en la memoria del proceso web. Tras reiniciar el servidor, el saldo es correcto pero el recibo desaparece.

### 2.7 Contexto entre pantallas

- La barra «Viene de…» muestra jugador, segmento, período, filtros, misión, recorrido y recomendación, con «← Volver» y «Quitar contexto».
- Se conserva en `sessionStorage`. El elemento de destino (misión, recorrido, seguimiento) queda resaltado y con el foco.
- **QA.** T1–T7 conservan el contexto (7/7).

## 3. Accesibilidad y móvil

- **axe** (`test/e2e/demo/a11y_ux.spec.ts`) en tema **oscuro y claro**, a **1280 y 390 px**, sobre:
  - la recomendación;
  - el formulario de seguimiento con error;
  - Perfil 360;
  - el asistente con vista previa y contexto;
  - el Constructor con la simulación;
  - el embudo;
  - el recibo.
- Resultado: **0 violaciones** y **sin desborde horizontal a 390 px**.
- Se corrigieron dos defectos de contraste:
  - la confirmación del canje, medida en mitad de la animación;
  - el texto de la recomendación, que heredaba el verde de `.ok`.
- Además:
  - el foco va al resultado de cada acción;
  - los diálogos usan `<dialog>` modal con Escape;
  - hay `aria-current` en los pasos del asistente y `aria-live` en los resultados;
  - las barras del embudo tienen `aria-label` con los valores.

## 4. Verificación

| Verificación | Resultado |
|---|---|
| `npm run typecheck` | limpio |
| `npm test` (PostgreSQL 16) | 250/250 |
| e2e demo (17 previas + `flujos_ux` 6 + `a11y_ux` 4) | **27/27** |
| e2e stack, web + worker + PostgreSQL 16 (19 previas + `flujos_ux` 2) | **21/21** |
| Tareas `ux-tasks` | 7/7 (antes 1/7) |

CI: `.github/workflows/crm-gamification.yml` ejecuta `npm run e2e` (los dos proyectos), así que las pruebas nuevas corren en CI sin cambios en el workflow.

## 5. Validación con operadores: pendiente

El protocolo para 5 operadores de SS1 está en [GUION.md](GUION.md), §9, con las tareas nuevas U1–U6. **No se ha realizado ninguna sesión.** Faltan los participantes, que coordina SS1.

Las métricas de este documento son automáticas. Miden si la interfaz *ofrece* el camino, no si un operador lo *entiende*.

## 6. Brechas abiertas, en orden

1. **P1. Persistir en PostgreSQL** el Centro de acciones (seguimientos) y el registro de canjes (recibos). Hoy sobreviven a recargar, no a reiniciar el servidor. Las monedas ya son durables.
2. **P1. Control Tower 22 % más lento** en quedar completo. Fix: que `/recommendations?report=tower` reutilice el resumen ya calculado, con una caché por tenant, período y versión de ingesta.
3. **P1. Sesiones con 5 operadores** (§5).
4. **P2. Programar el envío** con el calendario de la campaña, tras la aprobación.
5. **P2. Diagrama de recorrido con volumen por rama** y profundización desde Analítica.
6. **P3. Deshacer/rehacer y minimapa** en el lienzo.
7. **P3. Medir el acierto de las recomendaciones** con los seguimientos resueltos (KPI antes y después).

## 7. Calificación: qué sube y por qué

Solo sube una calificación cuando hay una capacidad completa de punta a punta, probada, con una mejora observable.

| Dimensión (AUDITORIA §3) | Antes | Ahora | Justificación |
|---|---|---|---|
| Accesibilidad y UX (peso 10) | 90 | **90, sin cambio** | Las tareas automáticas pasan de 1/7 a 7/7, y axe da 0 violaciones en las piezas nuevas. Pero la nota de 90 ya era una autoevaluación y la línea base mostró que estaba sobreestimada (1/7). No se sube hasta que lo confirmen los operadores (§5). |
| Funcionalidad (peso 25, objetivo 80) | 45 | **50** | Cuatro capacidades nuevas completas y probadas en demo y en la pila: recomendación con acceso directo en 6 reportes; seguimiento con contexto, idempotencia y vuelta al origen; campaña por segmento con vista previa sin efectos; simulación del borrador con el bloque que bloquea. Evidencia: e2e `flujos_ux` (demo y stack) y T1–T3, T6. |
| Operación (peso 10) | 55 | **55, sin cambio** | Seguimientos y canjes siguen en memoria (brecha 1). |
| Calidad y pruebas (peso 20) | 85 | **87** | Hay 8 e2e nuevas de recorrido completo con fallas inyectadas (respuesta perdida, reintento, recarga) y 4 de axe por tema y ancho, todas en CI. |

**Total ponderado: de 53 a 54,65 (≈ 55).**

- Funcionalidad: +5 × 0,25 = +1,25.
- Calidad: +2 × 0,20 = +0,40.
- El resto sin cambio.

El salto grande que queda pendiente sigue dependiendo de la integración real con SS1, que está bloqueada (401 / 2FA).
