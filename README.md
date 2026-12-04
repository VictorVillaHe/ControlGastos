# ControlGastos

App de control de gastos para Victor y sus amigos. Cada persona ve solo sus
gastos (login con Google o correo/contraseña). Opcional: cartera conjunta con
otra persona por invitación. Mobile-first, en español. Diseño similar a la app
actual de Victor (barra superior gris, navegación inferior, botón + flotante),
pero no idéntico.

## Archivos

- `index.html` — estructura de la app (rutas relativas).
- `app.js` — toda la lógica en un solo archivo.
- `styles.css` — estilos mobile-first (claro/oscuro).
- `firebase-config.js` — configuración real del proyecto "ControlGastos"
  (`controlgastos-2e1f5`). La config de Firebase es pública por diseño, igual
  que en FacturaIA.
- `manifest.json` + `sw.js` + `icon.svg` — PWA instalable.
- `database.rules.json` — reglas de Realtime Database.
- `README.md` — este archivo.

## Puesta en marcha (orden)

Estado al 3 dic 2026: proyecto Firebase "ControlGastos"
(`controlgastos-2e1f5`, plan Spark) creado, Realtime Database creada,
config ya puesta en `firebase-config.js` y **Authentication habilitado
(Google + correo/contraseña)**. Solo faltan los pasos 1–3:

1. **Reglas de la base**: en la consola → Realtime Database → Reglas, pega
   el contenido de `database.rules.json` (hoy la base está en modo
   bloqueado: `.read`/`.write` en `false`) y publica. Sin esto la app no
   puede leer ni escribir nada.
2. **Dominio autorizado**: en Authentication → Settings → Dominios
   autorizados, añade `victorvillahe.github.io` (necesario para que el
   regreso del login con Google vuelva a la app publicada).
3. **GitHub Pages**: sube estos archivos al repositorio
   `VictorVillaHe/ControlGastos` y activa Pages en la rama principal.
   El inicio con Google no funciona en visores embebidos (Muse, WhatsApp):
   hay que abrir el sitio en el navegador.
   - En iPhone/iPad el login con Google usa redirección directa; en
     escritorio primero intenta popup y si falla (bloqueado o error interno)
     cae a redirección, como en FacturaIA.
   - Si el correo/contraseña aún no existe, "Crear cuenta" la crea (mín.
     6 caracteres); "¿Olvidaste tu contraseña?" envía el correo de
     restablecimiento.
4. **Instalar como app (PWA)**: en Chrome Android, menú ⋮ → Instalar app.
   El service worker cachea la app para uso básico sin conexión.

## Modelo de datos (Realtime Database)

```
users/{uid}/profile            {name, email, currency:'MXN', createdAt}
users/{uid}/accounts/{id}      {name, type: cash|bank|credit|savings|investment|loan|emoney|other, createdAt}
users/{uid}/transactions/{id}  {date ISO, accountId, category, subcategory, note, amount,
                                type: income|expense|transfer_out|transfer_in,
                                tag, description, photoDataUrl?, transferId?, generatedKey?, createdAt}
users/{uid}/budgets/{category} {limit}
users/{uid}/recurring/{id}     {kind: income|expense, amount, accountId, category, subcategory,
                                note, tag, description, frequency: daily|weekly|monthly,
                                nextDate, active, createdAt}
users/{uid}/myWallets/{walletId}  true   (carteras conjuntas a las que pertenece)
usersByEmail/{email con '.' → ','}  uid  (para resolver invitaciones por correo)
wallets/{walletId}             {name, ownerUid, members:{uid:true}, createdAt}
wallets/{walletId}/accounts    igual forma que users/.../accounts
wallets/{walletId}/transactions igual forma que users/.../transactions
```

- **Transferencia** = 2 movimientos espejo (`transfer_out` en origen,
  `transfer_in` en destino) con el mismo `transferId`. Borrar o editar una
  transferencia afecta a los dos movimientos. La comisión opcional se guarda
  como un gasto aparte en la cuenta origen, categoría "Comisión" (también
  lleva el mismo `transferId`, así que se elimina junto con la transferencia).
- **Saldo de cuenta** = suma de movimientos con signo (ingreso +, gasto −,
  `transfer_out` resta, `transfer_in` suma). En tarjetas de crédito se muestra
  además "Saldo a pagar" = deuda total como número positivo en rojo
  (−saldo si el saldo es negativo, 0 si es positivo).
- **Recurrentes**: al guardar con "Repetir cada" se crea una plantilla. Al
  abrir la app se generan las instancias vencidas hasta hoy; cada instancia
  lleva `generatedKey = plantillaId + '_' + fecha`, así nunca se duplica, y
  la plantilla avanza su `nextDate`.
- **Moneda** (MXN/USD/EUR): en v1 solo cambia el símbolo y la etiqueta, sin
  conversión. Está indicado en la pantalla de ajustes.

## Importar el Excel

En "Más" → "Importar Excel" (también se ofrece en la primera sesión si no hay
movimientos). Se lee en el navegador con SheetJS por CDN.

Mapeo exacto de las 12 columnas del Excel real (4284 movimientos, dic 2019–
dic 2026): 0 fecha, 1 cuenta, 2 categoría, 3 subcategoría, 4 nota, 5 importe,
6 tipo, 7 etiqueta, 8 descripción, 9 importe duplicado (se ignora),
10 moneda, 11 duplicado (se ignora).

- Tipos: `Ingreso`→income, `Gastos`→expense, `Dinero ingresado`→transfer_in,
  `Dinero gastado`→transfer_out. `Saldo de Receitas` (1 fila, importe 0) se
  salta. `Modificar saldo` se importa como ajuste (income/expense según tipo).
- Las transferencias se emparejan por misma fecha + importe + tipos opuestos
  y comparten `transferId`; sin pareja se importan como movimiento suelto.
- Cuentas y categorías nuevas se crean automáticamente; los nombres de cuenta
  se limpian de espacios al final. Tipo de cuenta según el nombre (p. ej.
  `Free`/`U`/`Mercado pago` → tarjeta; `GBM`/`Nu`/`Terreno Villa Norte` →
  inversión; `Dinero en efectivo` → efectivo).
- Antes de escribir se muestra vista previa: total de movimientos, conteo por
  tipo, transferencias emparejadas/sueltas, cuentas nuevas y saldos
  resultantes por cuenta. La importación se escribe en un solo multi-path
  update a "Mi cartera".

Saldos que debe reproducir la importación (verificados contra el Excel real):

| Cuenta | Saldo |
|---|---|
| GBM | 259,199.00 |
| Terreno Villa Norte | 798,175.52 |
| Mercado Pago débito | 9,345.59 |
| Cuentas bancarias | 1,806.21 |
| Dinero en efectivo | 1,250.00 |
| Afore | 3,000.00 |
| IA maestría | 64,318.80 |
| Cetes Bonos | 112.99 |
| Nu | 0.00 |

## Ronda de mejoras (3 dic 2026, sin subir a GitHub aún)

Sin cambios incompatibles al modelo de datos. Campos nuevos de cuenta
(`includeInTotal`, `visible`, `description`, todos con defecto
true/true/'') y las cuentas viejas sin ellos se tratan como true/true/''.
El saldo siempre se sigue calculando por suma de movimientos.

1. **Modal "Nuevo movimiento" con encabezado fijo**: título + botón
   ← Volver en `position: sticky` (`.modal-head`), siempre visible al
   hacer scroll. El flujo de guardar no cambió.
2. **Filtro de cuentas según el tipo de movimiento** (criterio decidido):
   Ingreso = solo cuentas que pueden recibir ingresos, es decir, todas
   las visibles EXCEPTO tarjetas de crédito (son pasivos; un ingreso ahí
   no tiene sentido). Gasto = todas las visibles. Transferencia: "De" =
   todas las visibles, "A" = todas las visibles excepto la elegida en
   "De" (se actualiza al cambiar "De"). Las cuentas ocultas
   (`visible=false`) nunca aparecen en ningún selector. La rejilla se
   re-renderiza al cambiar de tipo; si la cuenta elegida deja de ser
   válida, se limpia la selección (vuelve a la primera válida).
3. **Vista Cuentas, grupos visibles**: encabezado por grupo con icono +
   nombre + total del grupo + número de cuentas, con fondo propio y borde
   de acento (colores existentes). El total del grupo respeta "Incluir en
   el Total".
4. **"Modificar saldo" fuera de las tarjetas**: cada tarjeta tiene un
   botón ⋯ que abre un menú (Ver detalle, Editar, Modificar saldo
   —reutiliza `adjustBalance()`—, Ocultar/Mostrar, Eliminar). Se cierra al
   tocar fuera o al elegir una opción.
5. **Detalle/extracto por cuenta**: al tocar una tarjeta se abre el
   detalle con ← Volver, nombre, pestañas Diario/Mensual/Anual, resumen
   del periodo (Depósito/Retiro/Balance/Saldo) y lista de movimientos con
   el saldo resultante de cada fila (acumulado cronológico desde todo el
   historial; la lista se muestra de más reciente a más antigua). Las
   transferencias se muestran como "Cuenta A → Cuenta B", monto azul si
   entra y rojo si sale. Diario agrupa por día dentro del mes elegido;
   Mensual y Anual son agregados por mes/año que al tocarlos llevan al
   Diario de ese mes.
6. **Editar cuenta** (lápiz ✎ en el detalle y en Gestionar cuentas):
   Tipo, Nombre, Dinero inicial (= saldo actual calculado; al guardar,
   si difiere se registra un ajuste "Modificar saldo" por la diferencia,
   sin guardar un campo `initialBalance` separado), Descripción,
   interruptor "Incluir en el Total", interruptor "Mostrar/Ocultar",
   Guardar y papelera. "Incluir en el Total" afecta de verdad los
   totales: `sums()` y los resúmenes de Transacciones, calendario,
   mensual, presupuestos, Estadísticas y totales de grupo filtran las
   cuentas excluidas; el saldo individual se sigue mostrando en su
   tarjeta y en su detalle. `visible=false` oculta la cuenta de Cuentas,
   selectores y detalle; sigue visible en Gestionar cuentas con el
   distintivo "Oculta". Eliminar pide confirmación y NO se permite si la
   cuenta tiene movimientos (avisa cuántos); solo se elimina con
   0 movimientos.
7. **Descargar Excel** (`buildExportRows()`, comprobable): exactamente
   los 12 encabezados del archivo original, en ese orden:
   `Según un período, Cuentas, Categoría, Subcategorías, Nota, MXN,
   Ingreso/Gasto, Etiqueta, Descripción, Importe, Moneda, Cuentas`.
   Filas de más reciente a más antigua; fecha `YYYY-MM-DD HH:MM:SS`
   (00:00:00 si solo hay fecha); columnas 6, 10 y 12 con el mismo
   importe; columna 7: Ingreso / Gastos / Dinero ingresado / Dinero
   gastado; las transferencias salen como dos filas (una por lado);
   "Modificar saldo" conserva su categoría y tipo. Botones en Más →
   Respaldo y en el encabezado de Cuentas. Exporta la cartera
   seleccionada, todos los movimientos. Archivo `ControlGastos.xlsx`
   (SheetJS, ya cargado por CDN para la importación).
8. **Gestionar cuentas**: se quitó la tarjeta grande "Nueva cuenta" de
   Cuentas. Botón discreto "Gestionar cuentas" en el encabezado abre la
   pantalla con TODAS las cuentas (incluidas las ocultas, con distintivo
   "Oculta"), cada fila con Editar / Ocultar-Mostrar / Eliminar (mismas
   reglas del punto 6) y al final el "Crear cuenta" (mismo formulario
   Nombre + Tipo, reutiliza `createAccount()`).
9. **Responsive de escritorio** (reglas añadidas al final de
   `styles.css`, el móvil no cambia): a partir de 900 px el contenido se
   centra con max-width 1100 px, la rejilla de cuentas es de 2 columnas
   (3 a partir de 1200 px), el modal va centrado con max-width 640 px y
   Estadísticas se muestra en dos columnas.

### Extras (misma ronda, pedidos por Victor)

- **E1. Editar y eliminar movimientos**: tocar un movimiento en Diario o
  en el detalle de cuenta abre el mismo formulario prellenado; al
  eliminar pide confirmación. Transferencia: editar/eliminar mueve o
  borra las dos patas juntas (mismo `transferId`). Si el movimiento
  tiene `generatedKey` (recurrente), al editar solo cambia esa instancia:
  `saveForm()` conserva `generatedKey` y no toca la plantilla.
- **E2. Saldo en el selector de cuentas**: la rejilla del formulario
  muestra el saldo actual debajo de cada nombre (reutiliza `balances()`),
  solo para las cuentas visibles y filtradas por el punto 2.
- **E3. Aviso de posible duplicado**: al guardar un movimiento NUEVO (no
  al editar), si ya existe otro el mismo día con misma cuenta, mismo
  importe y misma categoría, pregunta con `confirm()` si guardar de todos
  modos; si dice que no, no se guarda. En transferencias se comprueba la
  pata de salida. Solo avisa, no bloquea.
- **E4. Comparativa en Estadísticas**: debajo del pastel, mes actual vs
  mes anterior (ingresos, gastos y balance) con diferencia en $ y %,
  flecha ▲/▼ y color. Respeta "Incluir en el Total" (usa `sums()`).
- **E5. Búsqueda rápida en Transacciones**: campo en la parte superior de
  la vista que filtra la lista del Diario por descripción, categoría,
  cuenta o nota; insensible a mayúsculas y acentos. Funciona junto con
  el selector de mes. Calendario, Mensual y Total ignoran el filtro (los
  resúmenes del mes tampoco se filtran); la vista Nota conserva su propio
  buscador.

### Verificación de esta ronda

- `node --check app.js` y `node --check sw.js`: OK.
- Render con jsdom (`/tmp/cg-test2`, reinstalado): la pantalla principal
  carga sin errores JS no capturados (el aviso de Firebase es limitación
  de jsdom: no ejecuta el `import()` dinámico ni carga
  `firebase-config.js`, así que muestra "Falta configurar Firebase").
- Prueba de `buildExportRows()` con datos de ejemplo (ingreso, gasto,
  transferencia de dos lados, ajuste "Modificar saldo"): encabezados
  EXACTAMENTE los 12 en ese orden; columnas 6, 10 y 12 con el mismo
  importe en todas las filas; transferencia en 2 filas; ajuste conserva
  categoría y tipo; fecha `YYYY-MM-DD 00:00:00`; moneda MXN.
- Prueba de `isDuplicateTx()` con datos de ejemplo: detecta el duplicado
  exacto y no se dispara si cambia el importe, el día o (en
  transferencias) si no es la pata de salida.
- La comparativa (E4) se verificó por revisión de código (usa
  `monthTxsFor(shiftMonth(currentMonth, -1))` + `sums()` filtrado); no se
  ejecutó con datos reales en Firebase.

## Notas

- Sin librerías externas salvo Firebase (gstatic) y SheetJS (CDN, solo al
  importar). Los gráficos de Estadísticas son SVG inline calculados en JS.
- Las fotos de movimientos se comprimen en el navegador (máx. 800 px, JPEG
  0.7) y se guardan como data URL en la transacción.
- Apariencia claro/oscuro persiste en `localStorage`.
- Respaldo: "Más" → Exportar respaldo (JSON con cuentas, transacciones y
  presupuestos) / restaurar desde un JSON.
