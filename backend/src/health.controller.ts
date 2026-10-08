import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { PG, REDIS } from './infra';

@Controller('api/health')
export class HealthController {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(PG) private readonly pg: Pool,
  ) {}

  @Get()
  async check() {
    const [redis, db] = await Promise.all([
      this.redis.ping().then(() => 'ok', () => 'error'),
      this.pg.query('SELECT 1').then(() => 'ok', () => 'error'),
    ]);
    const status = { status: redis === 'ok' && db === 'ok' ? 'ok' : 'degraded', redis, db };
    if (status.status !== 'ok') throw new ServiceUnavailableException(status);
    return status;
  }
}
