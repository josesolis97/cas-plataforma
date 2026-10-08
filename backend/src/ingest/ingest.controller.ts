import { Body, Controller, HttpCode, Inject, Post, Query, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';
import { EVENTS_STREAM, POSITIONS_STREAM, REDIS } from '../infra';

// Tope aproximado por stream para acotar memoria si el consumidor se detiene.
const STREAM_MAXLEN = '1000000';

/**
 * Recibe el forwarding JSON de Traccar y lo encola en Redis Streams sin procesarlo,
 * para responder rápido y no frenar a Traccar. Solo accesible desde la red interna
 * de Docker (Caddy no enruta /internal/*) y además protegido por token.
 */
@Controller('internal/traccar')
export class IngestController {
  private readonly token = Buffer.from(process.env.INGEST_TOKEN ?? '');

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  @Post('positions')
  @HttpCode(200)
  async positions(@Query('token') token: string, @Body() body: unknown) {
    this.authorize(token);
    await this.redis.xadd(POSITIONS_STREAM, 'MAXLEN', '~', STREAM_MAXLEN, '*', 'data', JSON.stringify(body));
  }

  @Post('events')
  @HttpCode(200)
  async events(@Query('token') token: string, @Body() body: unknown) {
    this.authorize(token);
    await this.redis.xadd(EVENTS_STREAM, 'MAXLEN', '~', STREAM_MAXLEN, '*', 'data', JSON.stringify(body));
  }

  private authorize(token: string | undefined) {
    const given = Buffer.from(token ?? '');
    if (this.token.length === 0 || given.length !== this.token.length || !timingSafeEqual(given, this.token)) {
      throw new UnauthorizedException();
    }
  }
}
