import { classes } from '@ttshivers/automapper-classes';
import { AutomapperModule } from '@ttshivers/automapper-nestjs';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { TaskModule } from './core/task/task.module';
import { MqttModule } from './core/mqtt/mqtt.module';
import { HealthModule } from './core/health/health.module';
import { MaintenanceModule } from './modules/maintenance/maintenance.module';
import { WarmupService } from './warmup.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: 'config/kaeser_sc2.env',
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env?.LOG_LEVEL?.toLowerCase() ?? 'info',
        customProps: (req, res) => ({
          context: 'HTTP',
        }),
        transport: {
          target: 'pino-pretty',
          options: {
            singleLine: true,
            translateTime: 'SYS:standard',
          },
        },
      },
    }),
    ScheduleModule.forRoot(),
    AutomapperModule.forRoot({
      strategyInitializer: classes(),
    }),
    TaskModule,
    MaintenanceModule,
    MqttModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [AppService, WarmupService],
})
export class AppModule {}
