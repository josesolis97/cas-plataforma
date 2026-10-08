import { Global, Module, OnModuleDestroy, Inject } from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';

export const REDIS = Symbol('REDIS');
// Conexión aparte para XREADGROUP BLOCK, que ocupa la conexión mientras espera.
export const REDIS_BLOCKING = Symbol('REDIS_BLOCKING');
export const PG = Symbol('PG');

export const POSITIONS_STREAM = 'traccar:positions';
export const EVENTS_STREAM = 'traccar:events';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno ${name}`);
  return value;
}

@Global()
@Module({
  providers: [
    { provide: REDIS, useFactory: () => new Redis(requireEnv('REDIS_URL')) },
    { provide: REDIS_BLOCKING, useFactory: () => new Redis(requireEnv('REDIS_URL')) },
    { provide: PG, useFactory: () => new Pool({ connectionString: requireEnv('PLATFORM_DATABASE_URL'), max: 10 }) },
  ],
  exports: [REDIS, REDIS_BLOCKING, PG],
})
export class InfraModule implements OnModuleDestroy {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(REDIS_BLOCKING) private readonly redisBlocking: Redis,
    @Inject(PG) private readonly pg: Pool,
  ) {}

  async onModuleDestroy() {
    this.redisBlocking.disconnect();
    await this.redis.quit();
    await this.pg.end();
  }
}
