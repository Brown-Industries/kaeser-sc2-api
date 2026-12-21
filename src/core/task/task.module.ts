import { Module } from '@nestjs/common';
import { TaskService } from './task.service';
import { MqttModule } from '../mqtt/mqtt.module';
import { MaintenanceModule } from 'src/modules/maintenance/maintenance.module';
import { HealthModule } from '../health/health.module';

@Module({
  imports: [MqttModule, MaintenanceModule, HealthModule],
  providers: [TaskService],
  exports: [TaskService],
})
export class TaskModule {}
