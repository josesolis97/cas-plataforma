import { Module } from '@nestjs/common';
import { InfraModule } from './infra';
import { HealthController } from './health.controller';
import { IngestController } from './ingest/ingest.controller';
import { StreamConsumer } from './streams/stream.consumer';

@Module({
  imports: [InfraModule],
  controllers: [HealthController, IngestController],
  providers: [StreamConsumer],
})
export class AppModule {}
