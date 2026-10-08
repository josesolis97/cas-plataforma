-- Historial de telemetría propio de la plataforma, alimentado desde Redis Streams.
-- Traccar conserva solo historial de corto plazo; reportes e historial salen de acá.

CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE positions (
    time                timestamptz      NOT NULL,  -- fixTime del equipo
    device_id           integer          NOT NULL,  -- traccar_device_id
    traccar_position_id bigint           NOT NULL,
    server_time         timestamptz      NOT NULL,
    valid               boolean,
    lat                 double precision NOT NULL,
    lon                 double precision NOT NULL,
    altitude            real,
    speed_kmh           real,                       -- Traccar entrega nudos; se convierte al ingerir
    course              real,
    accuracy            real,
    protocol            text,
    attributes          jsonb            NOT NULL DEFAULT '{}'
);

SELECT create_hypertable('positions', by_range('time', INTERVAL '1 day'));

-- Idempotencia: el forwarding con reintentos y el stream pueden entregar duplicados.
CREATE UNIQUE INDEX positions_dedup_idx ON positions (device_id, time, traccar_position_id);

ALTER TABLE positions SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'device_id',
    timescaledb.compress_orderby   = 'time DESC'
);
SELECT add_compression_policy('positions', INTERVAL '7 days');

CREATE TABLE traccar_events (
    traccar_event_id bigint      PRIMARY KEY,
    device_id        integer     NOT NULL,
    type             text        NOT NULL,
    event_time       timestamptz NOT NULL,
    position_id      bigint,
    geofence_id      bigint,
    attributes       jsonb       NOT NULL DEFAULT '{}',
    received_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX traccar_events_device_time_idx ON traccar_events (device_id, event_time DESC);
