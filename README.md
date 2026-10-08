# Plataforma GPS — Fase 0

Infraestructura base: Traccar + PostgreSQL (Traccar) + TimescaleDB (plataforma) + Redis Streams + backend NestJS + Caddy.

## Flujo

1. El equipo envía datos a **Traccar** (puertos 5055 OsmAnd, 5027 Teltonika, 5004 Queclink).
2. Traccar reenvía cada posición y cada evento como JSON (POST) a `backend:/internal/traccar/*`.
3. El backend los encola en Redis Streams (`traccar:positions`, `traccar:events`) y responde enseguida.
4. Un consumidor (grupo `persist`) los guarda en TimescaleDB (`positions`, `traccar_events`) y
   actualiza el estado en vivo en Redis (`units:last`). Solo se pisa con una posición más nueva.

> El forwarder `redis` nativo de Traccar no se usa: hace `LPUSH` a una lista por dispositivo
> y no existe para eventos.

## Arranque

```bash
cp .env.example .env
# completar secretos: openssl rand -hex 24
docker compose up -d --build
docker compose ps
```

- Frontend placeholder: https://localhost (certificado local de Caddy)
- Salud del backend: `curl -k https://localhost/api/health`
- Web de Traccar (solo admin, por túnel): `ssh -L 8082:localhost:8082 servidor` → http://localhost:8082

## Prueba de punta a punta

1. Entrar a la web de Traccar, crear el usuario admin y un dispositivo con identificador `test001`.
2. Enviar una posición por OsmAnd:

   ```bash
   curl "http://localhost:5055/?id=test001&lat=-34.6037&lon=-58.3816&speed=40&timestamp=$(date +%s)"
   ```

3. Verificar:

   ```bash
   docker compose exec redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning XLEN traccar:positions'
   docker compose exec redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning HGETALL units:last'
   docker compose exec platform-db psql -U platform -c 'SELECT time, device_id, lat, lon, speed_kmh FROM positions ORDER BY time DESC LIMIT 5;'
   ```

## Pendiente para la Fase 1

- Retención corta en la base de Traccar (purga periódica de `tc_positions`).
- White label: `on_demand_tls` en Caddy con endpoint `ask` en el backend.
- Cliente de la API de Traccar (cuenta técnica) para altas de dispositivos y comandos.
- WebSocket (Socket.IO) filtrado por tenant a partir de `units:last` y el stream.
- Mensajes que fallan siempre (dead-letter): hoy se reintentan indefinidamente.
- Backups (pgBackRest) y monitoreo.
- `package-lock.json` versionado.
