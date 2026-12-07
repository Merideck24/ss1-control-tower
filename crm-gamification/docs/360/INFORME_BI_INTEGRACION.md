# Informe de Business Intelligence e integración con SS1 · 7 de diciembre de 2026

**Estado de la evidencia: todo lo de este informe está probado con datos sintéticos.** Este incremento no usó datos reales de SS1.

**Documento faltante:** el prompt pide adjuntar «SS1 – Casino Business Intelligence & Strategic Growth», pero no llegó a esta sesión. Por eso:
- El inventario de **11 operadores y 14 sites** (observado el 6 de diciembre) **no se verificó**.
- No se clasificó ningún entorno en producción, pruebas o demo.
- Las columnas de los reportes de SS1 son una **propuesta** que SS1 debe confirmar.

## 1. Qué se construyó

| Pieza | Dónde | Estado |
|---|---|---|
| Catálogo de KPI | `GET /api/bi/kpis` y la pestaña Business Intelligence | **Propuesta: falta la aprobación de Finanzas de SS1** |
| Reportes diario, semanal (ISO) y mensual | `GET /api/bi/report` (también en CSV) | Probado con datos sintéticos |
| Rankings por juego, categoría, proveedor y site | `GET /api/bi/rankings` (también en CSV) | Probado con datos sintéticos |
| Conciliación contra Financial Transactions | `POST /api/bi/reconcile` y formulario en la pestaña | Probado con un fixture sintético |
| Datos de juego en la apuesta | `bet.settled` acepta `game_id`, `provider_id` y `category` (opcionales, compatibles; documentados en AsyncAPI) | Probado con datos sintéticos |
| Catálogo de juegos de la demo | `DEMO_GAMES` (nombres y proveedores inventados) | Sintético |

**KPI del catálogo:**
- depósitos (netos de reversos) y retiros;
- apostado y premios;
- GGR, RTP, costo de bonos y NGR;
- jugadores activos, FTD y registros.

Cada KPI tiene fuente, fórmula, granularidad, moneda, zona horaria (America/Bogota), corte (medianoche local) y responsable.

**Rankings:** cada elemento muestra adquisición, retención, crecimiento y GGR por jugador. Las etiquetas «potencial» (poco visible), «emergente», «atípico» y «muestra insuficiente» tienen reglas a la vista:
- **Mínimo de muestra:** 20 jugadores y 200 apuestas.
- **Exclusiones:** apuestas sin juego y apuestas en cero.
- **Atípico:** un solo jugador aporta más del 50 % del GGR del período.

**Conciliación:** compara por día, tipo y moneda, con tolerancia cero. Las filas inválidas se rechazan con su número y el resultado queda en la auditoría. Ningún KPI financiero se presenta como conciliado mientras no haya cero diferencias; la pantalla lo muestra con la marca «Sin conciliar».

## 2. Pruebas

| Prueba | Qué verifica |
|---|---|
| `test/bi.test.ts` | Totales con reversos, retiros, GGR, RTP y NGR con el impuesto de la definición financiera. Corte a medianoche de Bogotá (un depósito de las 23:30 locales cae en su día). Semanas ISO, incluida la 53 de 2026. CSV. Granularidad inválida → 422 |
| `test/bi.test.ts` | Rankings con un caso atípico, uno de muestra insuficiente, uno emergente y retención del 100 % |
| `test/bi.test.ts` | Conciliación con `test/fixtures/bi/financial_transactions_sintetico.csv` (sintético): 1 diferencia detectada, 1 fila rechazada y auditoría. Un CSV sin las columnas requeridas → 422 |
| `test/e2e/demo/backoffice_forms.spec.ts` | La pestaña muestra el reporte, el ranking y el estado de los KPI; se puede cambiar la dimensión; sin violaciones de axe |

## 3. Integración con SS1 PAM

| Elemento | Estado | Evidencia |
|---|---|---|
| Contrato del PAM con fixtures sintéticos (dos adaptadores, la misma suite) | Hecho | `npm run pam:contract`, `test/pam_contract.test.ts` |
| Validación de filas y aislamiento de clientes del admin | Hecho | `test/pam_validation.test.ts` |
| `GET /admin/auth/me` real | **Bloqueado** | Requiere un entorno autorizado de SS1 |
| Reportes All Data, Games Report, Players Report y Financial Transactions reales | **Bloqueado** | Requiere acceso de solo lectura y filas anonimizadas por el canal seguro de SS1 |
| Bonus Campaigns, Currencies y Reconciliation | Pendiente | Después de los cuatro anteriores |

**Qué pedir a SS1, en una sola entrega** (ya redactado en `docs/SS1_SOLICITUD_FASE2.md`; hay que agregar los reportes de BI):
1. La URL del entorno autorizado.
2. Una credencial de solo lectura por el gestor de secretos.
3. `GET /admin/auth/me`.
4. Muestras anonimizadas de los cuatro reportes, con sus columnas y monedas.
5. El inventario vigente de operadores y sites, con su entorno.
6. Las definiciones financieras que Finanzas aprueba.

**Criterio de cierre:** con esos accesos, el contrato real sale sin discrepancias sin asignar y la conciliación de un mes da 0 diferencias o cada diferencia queda explicada. Con eso, el estado de los KPI pasa a «aprobada».

## 4. Lo que no se hizo y por qué

| Pendiente | Por qué no se hizo |
|---|---|
| Pronósticos para decisiones de catálogo | Sin datos reales no hay una línea base que validar. No se presentan pronósticos |
| Inventario y clasificación de operadores | Falta el documento adjunto y el acceso |
| RTP por juego frente al RTP teórico del proveedor | Falta el dato del proveedor; va en el contrato de Games Report |
