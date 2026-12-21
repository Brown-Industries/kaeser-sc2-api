import { Module } from '@nestjs/common';
import { PollHealthService } from './health.service';

@Module({
  providers: [PollHealthService],
  exports: [PollHealthService],
})
export class HealthModule {}
