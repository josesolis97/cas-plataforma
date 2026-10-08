# Frontend — Plataforma GPS

Frontend web propio sobre Traccar 6.x. React 19 + TypeScript + Vite, MapLibre GL, Tailwind CSS 4,
TanStack Query y Zustand.

## Pantallas

| Ruta | Qué hace |
|---|---|
| `/login` | Inicio de sesión con usuario de Traccar (soporta código 2FA si el usuario lo tiene activo) |
| `/` | Mapa en vivo con clustering + lista de unidades con búsqueda, filtro por estado y por grupo (o vista agrupada), y pestaña de geocercas |
| `/units/:id` | Igual que `/`, con el panel de detalle de la unidad (métricas, dirección, eventos 24 h, atributos, seguir) |
| `/history?unit=&from=&to=` | Recorrido coloreado por velocidad, resumen, reproducción 1×–16× y gráfico de velocidad |

Estados de unidad: **En movimiento**, **Detenido encendido**, **Detenido** y **Sin reporte** (offline o más
de 30 min sin datos). La regla está en `src/lib/status.ts`.

## Desarrollo

```bash
npm install
cp .env.example .env.local   # opcional: cambia el Traccar de destino
npm run dev                  # http://localhost:5173
```

`npm run dev` reenvía `/api` (HTTP y WebSocket) al Traccar de `TRACCAR_URL`, por defecto
`https://geo.castecnologia.com.ar`.

Otros comandos: `npm run build` (compila a `dist/`), `npm run lint`, `npx tsc -b`.

## Arquitectura

```
src/
  api/                 ← la ÚNICA capa que conoce a Traccar
    types.ts           ← modelo de dominio (Unit, Position en km/h, UnitEvent) + interfaz PlatformApi
    traccar/           ← adaptador: REST, WebSocket con reconexión, conversión de nudos a km/h
    index.ts           ← `export const api = traccarApi`  ← cambiar acá para usar el BFF propio
  stores/live.ts       ← estado en vivo (unidades, últimas posiciones, eventos) con Zustand
  components/map/      ← MapCanvas (estilos Calles/Satélite) + capas UnitsLayer y RouteLayer
  features/            ← auth, live, unit, history, shell
```

Las pantallas solo usan los tipos de `api/types.ts`. Para migrar al backend propio (BFF) se escribe
otro adaptador que implemente `PlatformApi` y se cambia una línea en `api/index.ts`.

## Producción: mismo dominio para la web y la API

Traccar responde CORS con `Access-Control-Allow-Origin: *`, y con ese valor el navegador **no envía
cookies**. Por eso el frontend tiene que servirse en el mismo dominio que `/api`, con un reverse proxy
delante. Ejemplo con Caddy:

```caddy
app.tudominio.com {
    encode gzip
    handle /api/* {
        reverse_proxy https://geo.castecnologia.com.ar {
            header_up Host {upstream_hostport}
        }
    }
    handle {
        root * /srv/frontend/dist
        try_files {path} /index.html
        file_server
    }
}
```

Caddy pasa el WebSocket (`/api/socket`) sin configuración extra. Con Nginx hay que agregar los
headers `Upgrade` y `Connection` en el `location /api/`.

## Notas

- **Eventos en vivo (avisos emergentes):** Traccar solo los envía por WebSocket si el usuario tiene una
  notificación configurada con el canal **web**. El panel de detalle sí muestra los eventos de las
  últimas 24 h desde los reportes, aunque no haya notificaciones configuradas.
- **Mapas:** "Calles" usa OpenFreeMap (vectorial, gratis, sin clave). "Satélite" usa Esri World
  Imagery, cuyos términos de uso hay que revisar antes de usarlo en producción comercial; se puede
  reemplazar por MapTiler en `src/components/map/styles.ts`.
- **Íconos por tipo de unidad:** salen del campo `category` del equipo en Traccar (Auto, Camión, Moto,
  Colectivo, etc., la misma lista que la web oficial). Usan Material Symbols (Apache 2.0) y la lista
  está en `src/lib/categories.ts`. Una categoría vacía o desconocida se muestra con un pin genérico.
- **Geocercas:** se leen de `/api/geofences`. Traccar guarda el área en WKT con orden "lat lon"
  (`CIRCLE`, `POLYGON`, `LINESTRING`); el parser está en `src/api/traccar/wkt.ts` y las que no se
  pueden interpretar se omiten. El color sale del atributo `color` de la geocerca. Por ahora son de
  solo lectura: se crean y editan desde Traccar.
- **Grupos:** se leen de `/api/groups`, incluidos los anidados ("Padre / Hijo"). El filtro de grupo se
  aplica a la lista y al mapa, y se recuerda en el navegador.
- **Combustible y temperatura:** se leen de `fuelLevel` (%), `fuel` (litros) y `temp1` (°C). En
  equipos **Teltonika**, Traccar solo traduce los IO a esos nombres si el campo *Modelo* del equipo
  coincide con FMB/FMC/FMM… (por ejemplo `FMB920`). Si no, el frontend lee los crudos como respaldo
  (`io72` temp., `io84` litros, `io89`/`io48` %), convierte los negativos y descarta los códigos de
  error del sensor (3000, 4000…). Ver `src/api/traccar/teltonika.ts`.
- **Color de marca (white label):** `--color-brand` en `src/index.css`.
- **Pendiente:** la lista de unidades todavía no está virtualizada. Con más de ~1.500 unidades
  conviene sumar TanStack Virtual, y separar MapLibre en su propio chunk (`dynamic import`) para
  bajar el bundle inicial.
