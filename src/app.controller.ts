import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AppService } from './app.service';
import { PollHealthService } from './core/health/health.service';
import { MqttService } from './core/mqtt/mqtt.service';

@ApiTags('General')
@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly health: PollHealthService,
    private readonly mqttService: MqttService,
  ) {}

  @Get()
  healthCheck(): string {
    return this.appService.healthCheck();
  }

  @Get('health')
  @ApiOperation({
    summary:
      'Polling health: 503 when MQTT polling is configured but no compressor poll has succeeded within HEALTH_STALE_AFTER_SEC.',
  })
  @ApiResponse({ status: 200, description: 'Polling is healthy.' })
  @ApiResponse({ status: 503, description: 'Polling is stale.' })
  pollHealth(@Res({ passthrough: true }) res: Response) {
    const pollingEnabled = this.mqttService.isEnabled();
    const snapshot = this.health.snapshot(pollingEnabled);
    res.status(
      snapshot.healthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
    );

    return {
      status: snapshot.healthy ? 'ok' : 'stale',
      mqtt: {
        enabled: pollingEnabled,
        connected: this.mqttService.isActive(),
      },
      compressor: {
        online: this.mqttService.isCompressorOnline(),
        lastSuccessAt: snapshot.lastSuccessAt,
        lastFailureAt: snapshot.lastFailureAt,
        consecutiveFailures: snapshot.consecutiveFailures,
        lastError: snapshot.lastError,
      },
      secondsSinceLastSuccess: snapshot.secondsSinceLastSuccess,
      staleAfterSeconds: snapshot.staleAfterSeconds,
    };
  }
}
