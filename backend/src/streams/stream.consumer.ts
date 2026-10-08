import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { hostname } from 'node:os';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { EVENTS_STREAM, PG, POSITIONS_STREAM, REDIS, REDIS_BLOCKING } from '../infra';

const GROUP = 'persist';
const BATCH_SIZE = 500;
const KNOTS_TO_KMH = 1.852;

// Estado en vivo por unidad. Solo se pisa si la posición es más nueva: los equipos
// mandan su buffer atrasado al reconectarse y no debe "retroceder" la unidad en el mapa.
const SET_LAST_POSITION = `
local ts = tonumber(redis.call('HGET', KEYS[2], ARGV[1]) or '0')
if tonumber(ARGV[2]) > ts then
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
  return 1
end
return 0`;

type StreamEntry = [id: string, fields: string[]];
type StreamBatch = [stream: string, entries: StreamEntry[]];

/** Consume los streams de Traccar y persiste en TimescaleDB. */
@Injectable()
export class StreamConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(StreamConsumer.name);
  private readonly consumer = `backend-${hostname()}`;
  private running = true;
  private loop?: Promise<void>;

  constructor(
    @Inject(REDIS_BLOCKING) private readonly blocking: Redis,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(PG) private readonly pg: Pool,
  ) {}

  async onApplicationBootstrap() {
    for (const stream of [POSITIONS_STREAM, EVENTS_STREAM]) {
      try {
        await this.redis.xgroup('CREATE', stream, GROUP, '0', 'MKSTREAM');
      } catch (err) {
        if (!String(err).includes('BUSYGROUP')) throw err;
      }
    }
    this.loop = this.run();
  }

  async onModuleDestroy() {
    this.running = false;
    await this.loop;
  }

  private async run() {
    // Primero lo que quedó pendiente (sin ACK) de una ejecución anterior, después lo nuevo.
    let cursor = '0';
    while (this.running) {
      try {
        const batches = (await this.blocking.xreadgroup(
          'GROUP', GROUP, this.consumer,
          'COUNT', BATCH_SIZE, 'BLOCK', 2000,
          'STREAMS', POSITIONS_STREAM, EVENTS_STREAM, cursor, cursor,
        )) as StreamBatch[] | null;

        const total = (batches ?? []).reduce((n, [, entries]) => n + entries.length, 0);
        if (cursor === '0' && total === 0) {
          cursor = '>';
          continue;
        }

        for (const [stream, entries] of batches ?? []) {
          if (entries.length === 0) continue;
          const payloads = entries.map(([, fields]) => JSON.parse(fields[fields.indexOf('data') + 1]));
          if (stream === POSITIONS_STREAM) await this.persistPositions(payloads);
          else await this.persistEvents(payloads);
          await this.redis.xack(stream, GROUP, ...entries.map(([id]) => id));
        }
      } catch (err) {
        this.log.error(`Error consumiendo streams: ${err}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private async persistPositions(payloads: any[]) {
    const rows = payloads
      .map((p) => p?.position)
      .filter((p) => p && p.deviceId != null && p.fixTime != null)
      .map((p) => ({
        time: new Date(p.fixTime).toISOString(),
        device_id: p.deviceId,
        traccar_position_id: p.id,
        server_time: new Date(p.serverTime ?? p.fixTime).toISOString(),
        valid: p.valid ?? null,
        lat: p.latitude,
        lon: p.longitude,
        altitude: p.altitude ?? null,
        speed_kmh: p.speed != null ? p.speed * KNOTS_TO_KMH : null,
        course: p.course ?? null,
        accuracy: p.accuracy ?? null,
        protocol: p.protocol ?? null,
        attributes: p.attributes ?? {},
      }));
    if (rows.length === 0) return;

    await this.pg.query(
      `INSERT INTO positions
         SELECT time, device_id, traccar_position_id, server_time, valid, lat, lon,
                altitude, speed_kmh, course, accuracy, protocol, attributes
         FROM jsonb_to_recordset($1::jsonb) AS x(
           time timestamptz, device_id integer, traccar_position_id bigint, server_time timestamptz,
           valid boolean, lat double precision, lon double precision, altitude real, speed_kmh real,
           course real, accuracy real, protocol text, attributes jsonb)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(rows)],
    );

    const pipeline = this.redis.pipeline();
    for (const row of rows) {
      pipeline.eval(
        SET_LAST_POSITION, 2, 'units:last', 'units:last:ts',
        String(row.device_id), String(Date.parse(row.time)), JSON.stringify(row),
      );
    }
    await pipeline.exec();
  }

  private async persistEvents(payloads: any[]) {
    const rows = payloads
      .map((p) => p?.event)
      .filter((e) => e && e.id != null)
      .map((e) => ({
        traccar_event_id: e.id,
        device_id: e.deviceId,
        type: e.type,
        event_time: new Date(e.eventTime).toISOString(),
        position_id: e.positionId || null,
        geofence_id: e.geofenceId || null,
        attributes: e.attributes ?? {},
      }));
    if (rows.length === 0) return;

    await this.pg.query(
      `INSERT INTO traccar_events (traccar_event_id, device_id, type, event_time, position_id, geofence_id, attributes)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
           traccar_event_id bigint, device_id integer, type text, event_time timestamptz,
           position_id bigint, geofence_id bigint, attributes jsonb)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(rows)],
    );
  }
}
