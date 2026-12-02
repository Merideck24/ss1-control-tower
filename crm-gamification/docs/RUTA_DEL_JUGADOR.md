# Ruta del jugador y ciclo de vida · SS1 CRM & Loyalty

**Estado al 2 de diciembre de 2026** (decisiones C-3, C-5 y C-7 del Control Tower 360°: el reto «Primeros pasos» ya no exige depósito, el aviso «cerca del siguiente nivel» usa la escalera de reconocimiento, y hay dos etapas nuevas: Descubrimiento y Soporte). Categoría CRM: todo jugador registrado **sin depósito** está en **Activación** (con sub-etapa «KYC pendiente» o «KYC verificado»); tras el primer depósito pasa a **Nuevo**. Esta es la definición vigente de la ruta del jugador. Está implementada en `src/gamification/route.ts` (`ROUTE_STAGES`, `playerRoute`, `operatorTasks`) y se prueba de punta a punta en `test/player_route_full.test.ts`. La evaluación completa está en [EVALUACION_INTEGRAL.md](EVALUACION_INTEGRAL.md).

## 1. Qué une la ruta

Hasta ahora había tres lecturas separadas del jugador:

| Lectura | Dónde | Qué mira |
|---|---|---|
| Embudo de Perfil 360 | `src/profile/journeyState.ts` | Registro → KYC → depósito → activación → recompensas → fidelidad |
| Ciclo de vida por actividad | `src/analytics/rfm.ts` (`lifecycleOf`) | Nuevo, activo, en riesgo, inactivo, reactivado |
| Gamificación | Retos, regalos, torneos, clasificaciones, concursos, logros | Qué mecánicas usa |

La ruta las combina en **una sola etapa por jugador**. Para cada etapa define criterio de entrada, objetivo, mecánicas permitidas, acciones proactivas, criterio de salida y KPI.

## 2. Etapas

El juego responsable manda sobre todo. Con restricción, caso de riesgo abierto o señal de riesgo en los últimos 30 días, la etapa es **Pausa** sin importar lo demás; con autoexclusión, **Baja**.

```mermaid
flowchart LR
  D[Descubrimiento] --> R[Registro] --> A[Activación: sin depósito<br/>KYC pendiente o verificado] --> N[Nuevo: FTD ≤ 14 d] --> H[Hábito] --> L[Fidelizado]
  H --> ER[En riesgo]
  L --> ER
  ER --> I[Inactivo]
  ER --> RE[Reactivado]
  I --> RE --> H
  classDef rg fill:#fde2e1,stroke:#b42318
  P[Pausa por juego responsable]:::rg
  B[Baja / autoexclusión]:::rg
```

*Cualquier etapa puede pasar a Pausa o a Baja; al levantarse la restricción, el jugador vuelve a la etapa que le corresponda por sus datos.*

| Etapa | Entra cuando | Objetivo | Mecánicas | Sale cuando | KPI |
|---|---|---|---|---|---|
| **Descubrimiento** (C-7) | Visitas o actividad en el sitio sin registro confirmado (visitante seudonimizado) | Conocer la marca y completar el registro | Ninguna con recompensa: sin cuenta no hay retos, premios ni boletos | Llega el registro del PAM | Visitantes que se registran |
| **Registro** | Sin registro confirmado (alta incompleta o falta el evento del PAM) | Datos y consentimiento | Ninguna con recompensa: el reto de bienvenida se abre con el primer depósito | KYC en curso o verificado | Registro → KYC verificado en 72 h |
| **Activación (sin depósito)** | Registrado y sin ningún depósito confirmado, con KYC pendiente o verificado. Categoría CRM «Activación» | Verificar la identidad si falta y hacer el primer depósito (FTD) | Con KYC pendiente: ninguna con incentivo. Con KYC verificado: bono de bienvenida (presupuesto y política). Regalo de bienvenida sin depósito | `deposit.settled` (pasa a Nuevo) | Registro → FTD en 7 días; registro → KYC en 72 h |
| **Nuevo** | FTD hace ≤ 14 días y reto de bienvenida sin completar | Primeras apuestas, conocer las mecánicas | Reto secuencial «Primeros pasos» (sin depósito ni KYC desde el 2 de diciembre, C-3), mini-juego gratis, torneo con inscripción | Completa el reto de bienvenida o pasan 14 días | Finalización del reto de bienvenida; D7 |
| **Hábito** | Activo (actividad ≤ 14 días), nivel de entrada (Bronce) | Volver con regularidad sin presionar el gasto | Retos diarios y semanales sin depósito, pase de temporada, torneos (también con boletos de entrada) y clasificaciones, álbum de medallas, tienda, predicciones gratis | Llega a Plata o cae a En riesgo | Días activos por semana; D30; incremento contra control |
| **Fidelizado** | Activo y nivel Plata o superior | Reconocimiento y pertenencia | Logros y tarjetas, concursos sin compra, regalos de nivel | Cae a En riesgo | Retención D30; participación en concursos |
| **Soporte** (C-7) | Registrado con al menos un ticket de soporte sin resolver | Resolver el caso y conocer la satisfacción | Las mecánicas siguen disponibles; no se envían campañas mientras el ticket está abierto | El último ticket abierto se resuelve | Tiempo hasta resolver; satisfacción (1 a 5) |
| **En riesgo** | 15 a 30 días sin actividad | Volver sin incentivar el gasto | Reto de regreso sin depósito ni apuesta; regalo de regreso (XP o monedas) | Vuelve (Reactivado) o pasa de 30 días (Inactivo) | Regreso en 14 días contra control |
| **Inactivo** | Más de 30 días sin actividad | Reconectar o dejar descansar | Regalo de regreso con vencimiento | Vuelve (Reactivado) | Reactivación a 30 días |
| **Reactivado** | Volvió tras más de 30 días sin actividad | Recuperar el hábito | Reto de regreso, torneo con inscripción | 14 días activo (Hábito) o vuelve a caer | D30 de reactivados |
| **Pausa por juego responsable** | Restricción, caso abierto o señal en 30 días | Protección: sin estímulos | Ninguna: inscripciones suspendidas, regalos en pausa, fuera de clasificaciones y sorteos | Se levanta la restricción y pasan 30 días sin señal | Cero incentivos entregados en pausa |
| **Baja / autoexclusión** | Autoexclusión | Respetar la decisión | Ninguna | Fin de la autoexclusión según el PAM | Cero contactos de marketing |

La etapa se consulta con `GET /players/:id/route` (también en Perfil 360). La definición sale de `GET /route/stages` y la distribución de `GET /route/distribution` (también en el Control Tower).

## 3. Acciones proactivas por jugador

Cada acción se **verifica contra la política** antes de mostrarse.

- **Marketing:** necesita un canal permitido (consentimiento, topes de frecuencia, horario) y, si lleva incentivo, que el incentivo esté permitido.
- **Bloqueada:** si la política no lo permite, la acción aparece como «bloqueada» con su motivo. Nunca se recomienda saltarse una restricción.
- **Una vez cumplida, desaparece:** por ejemplo, un regalo reclamado o un torneo en el que el jugador ya se inscribió.

| Acción | Etapa | Condición | Tipo | Mecánica | Hoy |
|---|---|---|---|---|---|
| Recordar la verificación | Cualquier etapa activa | KYC no verificado (también si ya depositó) | Servicio | Recorrido `j1_verification` | **Automática** (recorrido, 24 h) |
| Invitar al primer depósito | Activación | KYC verificado y sin depósitos | Marketing con incentivo | Bono de bienvenida | Automática para el bono (`jx_welcome_bonus`); la invitación es recomendación |
| Invitar al reto de bienvenida | Nuevo | FTD reciente, reto sin inscripción | Marketing | Retos | Recomendación |
| «Te falta poco» | Nuevo, Hábito | Reto inscrito con ≥ 50 % de avance | Marketing | Retos | Recomendación (el aviso en vivo al jugador sí es automático) |
| Recordar un regalo por vencer | Cualquiera activa | Regalo disponible que vence en < 48 h | Marketing | Regalos | Recomendación |
| Invitar a un torneo | Nuevo, Hábito, Fidelizado, Reactivado | Torneo con inscripción abierto y elegible | Marketing | Torneos | Recomendación |
| Invitar a un concurso | Nuevo, Hábito, Fidelizado, Reactivado | Concurso abierto, elegible y sin participar | Marketing | Concursos | Recomendación |
| Cerca del siguiente nivel | Nuevo, Hábito, Fidelizado | ≥ 50 % al siguiente nivel | Marketing | Fidelidad | **Automática** (`j4_loyalty_halfway`) |
| Felicitación de nivel | Fidelizado | Subida de nivel | Marketing (topes 2/día y 5/semana) | Fidelidad | **Automática** (`j5_level_up`) |
| Sugerir compartir un logro | Cualquiera activa | Logro de los últimos 7 días sin compartir | Marketing | Logros | Recomendación (el jugador decide y confirma) |
| Reto de regreso | En riesgo, Inactivo, Reactivado | Reto activo sin pasos de depósito ni apuesta | Marketing | Retos | Recomendación |
| Regalo de regreso | En riesgo, Inactivo | No hay reto de regreso disponible | Marketing con incentivo | Regalos | Recomendación |
| Solo servicio y juego responsable | Pausa | Restricción o señal | Servicio | Juego responsable | **Automática** (`jrg_intervention` ante señal de riesgo) |

«Recomendación» significa que la ruta calcula la acción y su estado (lista o bloqueada), pero todavía no hay un recorrido que la envíe sola. Conectarlas es la tarea 1 de §5.

## 4. Tareas proactivas para el equipo

`GET /proactive/tasks` alimenta la tarjeta «Tareas proactivas para el equipo» del Control Tower. Lista lo que espera una decisión humana o una corrección:

| Tarea | Cuándo aparece | Quién | Prioridad |
|---|---|---|---|
| Aprobar reto, regalo, torneo con bono o bases de concurso | Enviado a aprobación | Aprobador (otra persona) | Alta |
| Cerrar y conciliar un torneo | Terminó y pasó el margen de eventos tardíos | Analista | Alta |
| Aprobar resultados de un torneo | Cerrado con premios propuestos | Aprobador (no quien cerró) | Alta |
| Sortear o elegir ganadores | Concurso cerrado | Analista | Alta |
| Aprobar ganadores | Ganadores propuestos | Aprobador (no quien eligió) | Alta |
| Cerrar la inscripción de un concurso | Pasó la fecha de cierre | Analista | Media |
| Regalo que vence con pocos reclamos | < 20 % reclamado y vence en < 48 h | Analista | Media |
| Concurso con sorteo de demostración | Sorteo abierto sin mecanismo autorizado | Admin de tenant | Media |
| Bonos sin confirmar | Respuesta incierta del servicio de bonos | Analista | Media |
| Fallas de entrega | Hay fallas en la cola | Analista | Media |
| Regalos en pausa | Jugadores con restricción al reclamar | Oficial de juego responsable | Baja |
| Reto sin grupo de control | Reto activo con monedas o bono y sin control | Analista | Baja |

## 5. Siguientes pasos de la ruta

1. **Enviar solas las recomendaciones.** Emitir eventos internos (`gift.expiring`, `challenge.near_completion`, `route.stage_changed`) para que el Constructor dispare recorridos con política, topes y grupo de control, como ya pasa con el nivel y el KYC.
2. **Precalcular la etapa en el worker.** Hoy se calcula al consultar, unos 0,6 ms por jugador: 0,7 s para 1.223 jugadores, aproximadamente 1 minuto para 100.000.
3. **Medir por etapa.** Usar el impacto con grupo de control (`GET /challenges/:id/impact`) para los retos de regreso y de bienvenida, y fijar las metas de los KPI con los primeros datos reales de SS1.
