# Evaluación integral · SS1 CRM & Loyalty

**Fecha: 29 de noviembre de 2026** (commit `5038849`, CI verde: https://github.com/Merideck24/ss1-control-tower/actions/runs/46204802187). Prueba completa del sistema con la gamificación ampliada. Cubre funcionalidades, flujo del jugador de punta a punta, resultados sobre los datos de la demo, defectos encontrados y tareas proactivas.

- La ruta del jugador y su ciclo de vida están en [RUTA_DEL_JUGADOR.md](RUTA_DEL_JUGADOR.md).
- La matriz de funcionalidades por área está en [GAMIFICACION.md](GAMIFICACION.md).

**Datos.** Todo es sintético; no se usaron datos reales de SS1. La prueba contra el PAM real sigue esperando accesos ([CONTINUIDAD.md](../CONTINUIDAD.md)).

## 1. Resumen

| | Resultado |
|---|---|
| Pruebas unitarias y de integración | **225 de 225**, incluidas las 17 de PostgreSQL 16 (reinicios, réplicas, RLS) |
| Pruebas de navegador, demo publicada | **16 de 16** (axe sin violaciones en cada pantalla revisada; sin desborde a 390 px) |
| Pruebas de navegador, servidor real | **19 de 19** (web + worker + PostgreSQL) |
| Contrato PAM con fixtures sintéticos | Detecta todas las discrepancias sembradas (resultado esperado: «con discrepancias») |
| Tipos | `tsc` sin errores (CRM y kit Vue) |
| Ruta completa de un jugador | 11 etapas recorridas; en cada una se verifican etapa, acciones proactivas, efectos y cifras |
| Defectos encontrados | **4**, todos corregidos y con prueba (§5) |

## 2. Cómo se probó

1. **Ruta completa de un jugador** (`test/player_route_full.test.ts`). Un jugador sintético pasa por todas las etapas y, en cada una, se comprueba:
   - **Etapa:** la que calcula la ruta.
   - **Acciones proactivas:** cuáles aparecen, si están listas o bloqueadas, y que la cumplida desaparece.
   - **Efecto en el módulo:** el resultado en retos, regalos, torneos, clasificaciones, concursos, fidelidad y juego responsable.
   - **Cifras:**
     - el saldo de XP es igual a la suma del libro;
     - el saldo de monedas es igual a la suma de su libro;
     - cada premio tiene un solo asiento;
     - cada paso queda en la auditoría.

   Las etapas recorridas son:
   - verificación → primer depósito → activación (regalo de bienvenida, reto de bienvenida) → hábito (torneo, clasificación, concurso, logro) → fidelizado;
   - en riesgo → inactivo → reactivado;
   - pausa por juego responsable → baja.
2. **Cola de tareas para operadores.** En la misma prueba, cada decisión humana pendiente aparece como tarea y desaparece al resolverse:
   - cerrar el torneo y aprobar sus resultados;
   - sortear y aprobar ganadores;
   - revisar los regalos en pausa.
3. **Política.** Sin consentimiento, las acciones de marketing aparecen bloqueadas con su motivo. Con el tope de frecuencia agotado también quedan bloqueadas, y se liberan al día siguiente.
4. **Suites completas** (unitarias, PostgreSQL, navegador en la demo y contra el servidor real).
5. **Evaluación sobre la demo:**
   - 1.223 jugadores sintéticos con 90 días de historia;
   - distribución por etapa y acciones listas o bloqueadas;
   - cola de tareas, métricas de retos y regalos, impacto.

## 3. Funcionalidades

| Área | Flujo probado | Resultado | Evidencia |
|---|---|---|---|
| Perfil e ingesta | Eventos → perfil 360 con procedencia; duplicados ignorados | Correcto | `crm01_*`, `replay` |
| Políticas y juego responsable | Consentimiento, topes, horario, fallo cerrado sin estado de juego responsable; pausa y baja | Correcto | `crm04_08_policy`, `player_route_full` (pasos 8 y 9) |
| Recorridos (Constructor) | Verificación, bono de bienvenida, aviso de nivel e intervención de juego responsable disparados por eventos | Correcto | `crm03_*`, `constructor_lifecycle`, `player_route_full` (paso 1) |
| Fidelidad y libros | XP y monedas durables, reversos compensatorios, réplica | Correcto | `db_runtime` 9, `player_route_full` (cifras) |
| Retos | Bienvenida secuencial, avance en vivo, recompensa confirmada, suspensión por señal | Correcto | `gamification_challenges`, `player_route_full` (pasos 3 a 8) |
| Regalos | Aprobación, asignación, recordatorio por vencer, reclamación única, pausa por juego responsable | Correcto tras corregir H-3 | `gamification_gifts`, `player_route_full` |
| Torneos | Inscripción, cierre conciliado, aprobación de resultados antes de pagar | Correcto | `gamification_tournaments`, `player_route_full` (paso 5) |
| Clasificaciones | Fila propia, empates, privacidad | Correcto | `gamification_tournaments`, `leaderboards.spec` |
| Concursos | Participación con requisito de perfil, sorteo, aprobación de ganadores | Correcto. En producción falta el sorteo autorizado | `gamification_contests`, `player_route_full`, `contests.spec` |
| Logros y tarjetas | Logro «Retador», sugerencia de compartir | Correcto | `gamification_challenges`, `player_route_full` (paso 4) |
| Impacto | Grupo de control, D7/D30, cohortes | Correcto tras corregir H-1 | `gamification_impact`, `player_route_full` (regresión) |
| Ruta y tareas proactivas | Etapa, acciones verificadas contra la política, cola del equipo | Nuevo; correcto | `player_route_full`, `route.spec` |
| Control Tower y Perfil 360 | Tareas, distribución por etapa, ruta del jugador | Correcto tras corregir H-2 | `route.spec`, `findings.spec` |

## 4. Resultados sobre la demo (1.223 jugadores)

**Jugadores por etapa** (recalculado el 29 de noviembre con la categoría «Activación = sin depósito» y el reto de bienvenida con depósito mínimo)

| Etapa | Jugadores | Lectura |
|---|---:|---|
| Activación (sin depósito) | 675 | **55 %**: 113 con KYC pendiente y 562 verificados que pueden depositar. Es el mayor cuello de botella |
| Nuevo (FTD ≤ 14 d) | 72 | |
| Hábito | 94 | |
| Fidelizado | 127 | |
| En riesgo | 98 | Candidatos al reto o regalo de regreso |
| Inactivo | 75 | |
| Reactivado | 15 | |
| Pausa por juego responsable | 19 | Solo servicio; ningún incentivo |
| Baja | 48 | Ningún contacto de marketing |

Antes, 74 jugadores que ya habían depositado pero tenían el KYC pendiente quedaban en «Verificación». Ahora se clasifican por su actividad y siguen recibiendo el recordatorio de KYC.

**Acciones proactivas**

| Acción | Listas | Bloqueadas |
|---|---:|---:|
| Invitar al primer depósito (Activación, KYC verificado) | 517 | 45 |
| Invitar a un concurso | 274 | 28 |
| Recordar KYC (servicio) | 187 | 0 |
| Reto de regreso | 127 | 10 |
| Cerca del siguiente nivel | 91 | 5 |
| Invitar al reto de bienvenida | 59 | 11 |
| Sugerir compartir un logro | 46 | 4 |
| Regalo de regreso | 40 | 5 |
| Solo servicio (juego responsable) | 19 | 0 |
| «Te falta poco» en un reto | 6 | 0 |

Las acciones bloqueadas lo están por consentimiento, topes de frecuencia o juego responsable.

**Tareas para el equipo hoy:**
- el concurso usa el sorteo de demostración;
- hay 60 fallas de entrega en la cola;
- el reto «Primeros pasos» no tiene grupo de control.

**Retos:**
- «Primeros pasos»: 24 inscritos, inicio 75 %, finalización 25 %.
- «Descubre algo nuevo»: con 20 % de control; 8 inscritos, finalización 50 %.

El impacto todavía no tiene jugadores maduros: D7 exige 14 días desde la exposición.

## 5. Defectos encontrados y corregidos

| # | Defecto | Efecto | Corrección | Prueba |
|---|---|---|---|---|
| H-1 | Leer la ruta o la distribución desde el backoffice contaba como **exposición** al reto | Sesgaba la medición de impacto: en la demo, 1.035 jugadores «expuestos» sin haber visto el reto; los reales eran 18 | Las vistas internas no exponen (`playerView(..., { expose: false })`); solo el sitio y la actividad del jugador | `player_route_full` (regresión) |
| H-2 | El Control Tower esperaba a calcular la ruta de todos los jugadores antes de mostrarse | Pantalla en «Cargando…» más tiempo; falló `findings.spec` #12 | Las tareas y la distribución se cargan después de pintar | `findings.spec`, `route.spec` |
| H-3 | Un regalo con cupo se asignaba en **orden alfabético de id** | Sesgo por canal de adquisición: con cupo de 500, el regalo de la demo fue solo a jugadores de afiliados y Google (0 de 318 de Meta, 0 de 124 orgánicos) | Orden estable por hash de regalo y jugador (determinista, sin depender del id). Ahora el reparto es proporcional: Meta 155, Google 180, afiliados 103, orgánicos 58 | `gamification_gifts` |
| H-4 | Al calcular las acciones, una acción con incentivo no revisaba el consentimiento del canal | Se marcaba «lista» una invitación a quien no dio consentimiento | Toda acción de marketing exige un canal permitido y, si lleva incentivo, el incentivo permitido | `player_route_full` («sin consentimiento») |

## 6. Observaciones (no son defectos)

- **Los recorridos de bienvenida agotan el tope del día.** Tras verificarse, el jugador ya recibió los mensajes de bienvenida y la invitación al primer depósito queda bloqueada hasta el día siguiente. Es correcto (respeta los topes), pero conviene decidir el orden de prioridad de los mensajes de bienvenida.
- **El reto «Primeros pasos» era elegible sin KYC ni depósito** (1.035 elegibles). **Decidido (29 de noviembre):** sigue sin exigir KYC, pero exige **al menos un depósito confirmado** (`min_deposits: 1`). Sin depósito el jugador ve «Disponible después de tu primer depósito» y no puede inscribirse. El requisito es de entrada: el depósito no es un paso premiado del reto. **Revertido el 2 de diciembre (C-3):** el reto vuelve a estar abierto sin depósito; el requisito `min_deposits` sigue disponible para otros retos, y la categoría Activación del CRM (registrado sin depósito) no cambia.
- **Rendimiento.** La distribución por etapa se calcula al consultar: 0,7 s para 1.223 jugadores (unos 0,6 ms por jugador). Con 100.000 jugadores tardaría alrededor de un minuto, así que hay que precalcularla en el worker.

## 7. Tareas proactivas siguientes (en orden)

1. **Conectar las recomendaciones a recorridos:** regalo por vencer, «te falta poco», reto de regreso e invitaciones. Se haría con eventos internos que el Constructor dispare con política, topes y grupo de control. Hoy son automáticas solo las de KYC, bono de bienvenida, nivel e intervención de juego responsable.
2. **Precalcular etapa y acciones en el worker** y guardar el cambio de etapa como evento (`route.stage_changed`), para medir el tránsito entre etapas.
3. **Agregar grupo de control** a «Primeros pasos» en su próxima versión: hoy es la tarea «Medición» de la cola.
4. **Atacar el cuello de botella «Activación»** (55 %, sin depósito) con un experimento con grupo de control sobre la invitación, sin aumentar la presión: los topes se mantienen.
5. **Dependencias de SS1:**
   - mecanismo de sorteo autorizado;
   - eventos `player.activity` del sitio;
   - prueba de contrato real del PAM.
