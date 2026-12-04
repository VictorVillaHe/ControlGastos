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

## Notas

- Sin librerías externas salvo Firebase (gstatic) y SheetJS (CDN, solo al
  importar). Los gráficos de Estadísticas son SVG inline calculados en JS.
- Las fotos de movimientos se comprimen en el navegador (máx. 800 px, JPEG
  0.7) y se guardan como data URL en la transacción.
- Apariencia claro/oscuro persiste en `localStorage`.
- Respaldo: "Más" → Exportar respaldo (JSON con cuentas, transacciones y
  presupuestos) / restaurar desde un JSON.
