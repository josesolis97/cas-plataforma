# cas-docs

Servicio de documentos, vencimientos y viajes/remitos detrás de `/docs-api`.

## Acceso a viajes (`casTrips`)

Toda ruta de viajes, remitos, paradas y archivos de remito requiere el atributo de usuario de Traccar `casTrips`.

- Se habilita solo con el booleano `true` o con un texto que, sin espacios y en minúsculas, sea `"true"`. `"1"`, `"yes"`,
  `false` o ausente: deshabilitado.
- No hay excepción para administradores. Las rutas de documentos y vencimientos no se ven afectadas.
- Orden de verificación: ruta conocida, mismo origen, sesión (401), `casTrips` (403 `trips_forbidden`), solo lectura
  (403 `readonly`), visibilidad del dispositivo.
  La verificación se ejecuta antes de cualquier búsqueda, por lo que un usuario rechazado no puede saber si un viaje,
  remito o dispositivo existe.
- El atributo solo se lee, nunca se escribe.

### Desactualización

El valor proviene del usuario de la sesión guardado en la caché de sesiones (TTL por defecto de 10 s). Otorgarlo o
revocarlo para LECTURAS tiene efecto dentro de un TTL. Las escrituras resuelven la sesión en el momento, por lo que una
revocación detiene las escrituras de inmediato.

## Alertas de temperatura

Un proceso opcional vigila los viajes ABIERTOS que tienen al menos una línea de cadena de frío (una línea de remito con
`tempMin` y `tempMax`) y envía un correo a los destinatarios de la unidad cuando la temperatura sale del rango, cuando el
sensor deja de reportar y cuando se recupera. Solo LEE de Traccar (GET `/api/devices` y GET `/api/positions`, con un
token bearer); nunca escribe. Sin token o sin la configuración SMTP completa queda apagado, registra una única línea
`docs.alerts.disabled` con el motivo, y el resto del servicio se comporta exactamente igual que antes.

Reglas resumidas: una excursión debe durar 5 minutos (según la hora del fix) antes del primer correo; se repite cada 30
minutos; 15 minutos sin datos envían un correo de "sin datos"; como máximo 10 correos de alerta por viaje (solo cuentan
los correos efectivamente enviados, las recuperaciones nunca cuentan); un único correo de recuperación, solo si se envió
una alerta de ese episodio. Cerrar o eliminar un viaje detiene todo sin enviar correos.

### Cómo usarlas

Las alertas necesitan dos cosas en la misma unidad: **quién** recibe los correos, configurado en Traccar, y **qué rango**
aplica, configurado en los remitos del viaje. Primero hay que habilitar el proceso (ver Configuración más abajo).

1. **Destinatarios (Traccar, una vez por unidad).** Como administrador, editar la unidad en Traccar, abrir **Atributos** y
   agregar `alertEmails` con una o más direcciones separadas por comas, por ejemplo `ops@example.com, cold@example.com`.
   Guardar. Ver [Destinatarios](#destinatarios-el-atributo-de-dispositivo-alertemails) para el formato aceptado.
2. **Viaje (plataforma CAS).** Ir a **Viajes**, hacer clic en **Abrir viaje** y elegir esa unidad. Las alertas solo
   funcionan mientras el viaje está abierto.
3. **Rango (plataforma CAS, por línea de remito).** En el viaje, hacer clic en **Agregar remito** y, en cada línea de
   producto que deba mantenerse refrigerada, completar **ambos** campos: **Temp. mín. °C** y **Temp. máx. °C**. Una línea
   con solo uno de ellos, o con ninguno, nunca dispara alertas. Los rangos se pueden editar mientras el viaje está
   abierto; la siguiente verificación usa los valores nuevos.
4. **Esperar.** El proceso verifica cada minuto. El sensor de temperatura de la unidad (`temp1`) se compara con cada
   línea de cadena de frío del viaje; salir de cualquiera de sus rangos cuenta como fuera de rango.
5. **Cerrar el viaje** cuando termina la entrega. Eso detiene las alertas; no se envía ningún correo al cerrar o
   eliminar un viaje.

**Correos enviados.** El asunto es `[CAS] <evento> - <unidad> - Viaje #<id>`, y el cuerpo incluye la unidad, el viaje,
los remitos, las líneas afectadas y sus rangos, la última temperatura y enlaces a la unidad y al viaje.

| Evento | Cuándo |
|---|---|
| `Temperatura fuera de rango` | La temperatura lleva 5 minutos fuera de rango. |
| `Temperatura fuera de rango (continúa)` | Cada 30 minutos mientras siga fuera de rango. |
| `Sin datos de temperatura` | Sin lecturas válidas durante 15 minutos (sensor desconectado, unidad sin conexión, valores inválidos). |
| `Sin datos de temperatura (continúa)` | Cada 30 minutos mientras sigan sin llegar datos. |
| `Temperatura normalizada` | Vuelve al rango, solo si se envió una alerta de fuera de rango en ese episodio. |
| `Datos de temperatura restablecidos` | Vuelven las lecturas válidas, solo si se envió una alerta de sin datos en ese episodio. |

Se envían como máximo 10 correos de alerta por viaje; los correos de recuperación no cuentan. Una vez alcanzado el
límite, no se envían más alertas para ese viaje, así que hay que abrir un viaje nuevo si la unidad sigue viajando.

**Prueba rápida.** En una unidad que tenga sensor y `alertEmails`, abrir un viaje y agregar una línea de remito cuyo
rango la temperatura actual ya incumpla (por ejemplo mín. 50, máx. 60). El primer correo debería llegar unos 5 minutos
después. Luego cerrar el viaje, o corregir el rango para recibir el correo de recuperación.

**¿No llega nada?** Verificar, en este orden:
- La unidad tiene `alertEmails` con una dirección simple `nombre@dominio.tld`.
- El viaje está abierto y la línea tiene mínimo y máximo.
- La unidad es visible para el usuario técnico de Traccar (ver más abajo).
- Los logs: `docker logs cas-docs | grep alert` muestra `docs.alerts.enabled`, `docs.alert.sent`,
  `docs.alert.no_recipients` o `docs.alert.send_failed`.

### Configuración

Definir estas variables en `cas-docs/.env` (ignorado por git; `.env.example` lista los nombres). El archivo es opcional:
compose lo carga con `required: false`, y las entradas de `environment:` en `docker-compose.server.yml` tienen
prioridad sobre él.

| Variable | Valor por defecto | Significado |
|---|---|---|
| `DOCS_TRACCAR_TOKEN` | vacío | Token bearer del usuario técnico de Traccar. Vacío: alertas apagadas. Se envía solo en el encabezado `Authorization`. |
| `DOCS_SMTP_HOST` | vacío | Servidor SMTP. Vacío: alertas apagadas. |
| `DOCS_SMTP_PORT` | `587` | 587 y otros usan STARTTLS (obligatorio); 465 usa TLS implícito. |
| `DOCS_SMTP_USER` | vacío | Usuario SMTP. Vacío: alertas apagadas. |
| `DOCS_SMTP_PASSWORD` | vacío | Contraseña SMTP. Vacío: alertas apagadas. |
| `DOCS_SMTP_FROM` | vacío | Dirección del remitente. Vacío: alertas apagadas. |
| `DOCS_ALERT_POLL_MS` | `60000` | Intervalo de consulta; los valores menores a `15000` se elevan a `15000`. |

Los enlaces de los correos usan `DOCS_PUBLIC_URL`; las horas usan `DOCS_TZ`. Los valores faltantes o inválidos
deshabilitan el proceso; nunca impiden que el servicio arranque. Los logs registran solo ids, cantidades y códigos,
nunca direcciones, el token ni valores SMTP.

### Destinatarios: el atributo de dispositivo `alertEmails`

Los destinatarios provienen del atributo de dispositivo de Traccar `alertEmails`, un texto con direcciones separadas por
`,` o `;`:

    alertEmails = ops@example.com, cold-chain@example.com

Las direcciones se recortan, se pasan a minúsculas y se deduplican; las entradas que no son una dirección simple
`local@dominio.tld` (nombres visibles, comillas, corchetes angulares, saltos de línea) se descartan, y se conservan como
máximo 10. Una unidad sin direcciones válidas no envía nada ni suma al contador; el proceso registra
`docs.alert.no_recipients` solo con la cantidad de entradas inválidas. El atributo se edita en la interfaz de Traccar
(dispositivo, atributos); este servicio nunca lo escribe.

### Usuario técnico de Traccar y token

Usar un usuario de Traccar **no administrador** y de **solo lectura**. Producción reutiliza el usuario técnico de
cas-odometer, con su propio token. Con un usuario no administrador, `all=true` devuelve solo los dispositivos vinculados
a ese usuario, por lo que el proceso solo vigila esas unidades. **Vincular a ese usuario todas las unidades que
transporten cargas de cadena de frío**; de lo contrario, sus viajes nunca generan alertas. Evitar un administrador:
`readonly` puede no restringir a los administradores, por lo que un token filtrado podría tener control total.

Generar un token para ese usuario en Traccar (Cuenta, Token, o `POST /api/session/token` con la sesión iniciada como ese
usuario) y colocarlo en `DOCS_TRACCAR_TOKEN`. Un token rechazado (401/403) hace que el proceso reintente solo cada 15
minutos y registre `docs.alerts.cycle.failed` con `kind: auth`.

### Habilitación y reversión

Habilitar: completar las variables en `cas-docs/.env`, luego redesplegar solo este servicio
(`docker compose -f docker-compose.server.yml up -d --no-deps --force-recreate docs`) y buscar la línea de log
`docs.alerts.enabled`. Cada línea de `.env` debe ser `NOMBRE=valor`, sin espacios alrededor del `=` y sin el prefijo
`export`. Encerrar entre comillas simples cualquier valor que contenga `$`.

Reversión, de la más rápida a la más lenta:

1. Vaciar o eliminar `DOCS_TRACCAR_TOKEN` (o cualquier valor `DOCS_SMTP_*`) en `cas-docs/.env` y reiniciar `docs`: el
   proceso queda apagado.
2. Revertir el cambio y redesplegar. Las dos tablas de alertas (`trip_alert_state`, `trip_alert_outbox`) quedan en la
   base de datos y las versiones anteriores las ignoran; para deshacer también la marca de migración, ejecutar
   `PRAGMA user_version = 3` en la base de datos.

Un correo en curso al detener el servicio puede volver a enviarse después del reinicio (la entrega es "al menos una
vez").
