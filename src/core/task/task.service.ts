import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Logger } from 'nestjs-pino';
import { MaintenanceService } from 'src/modules/maintenance/maintenance.service';
import { MqttTopic } from 'src/modules/shared/enum/Mqtt';
import { describeError, PollHealthService } from '../health/health.service';
import { MqttService } from '../mqtt/mqtt.service';

export const POLL_BACKOFF_BASE_MS = 1000;
export const POLL_BACKOFF_MAX_MS = 60000;

@Injectable()
export class TaskService {
  private operationalInFlight = false;
  private sessionInFlight = false;
  private minuteInFlight = false;

  // Back-off after a failed operational poll. Polling never stops: it waits
  // backoffMs (doubling up to POLL_BACKOFF_MAX_MS) and tries again.
  private backoffMs = 0;
  private nextPollAt = 0;

  private exiting = false;

  constructor(
    private readonly mqttService: MqttService,
    private readonly maintenanceService: MaintenanceService,
    private readonly health: PollHealthService,
    private readonly logger: Logger,
  ) {}

  private canPoll(now = Date.now()): boolean {
    return this.mqttService.isActive() && now >= this.nextPollAt;
  }

  @Cron(CronExpression.EVERY_SECOND)
  async everySec() {
    // One poll at a time: with maxSockets 1, overlapping polls would queue
    // behind a hung request instead of failing.
    if (this.operationalInFlight || !this.canPoll()) return;
    this.operationalInFlight = true;

    try {
      const res = (await this.maintenanceService.getOperational()).toObj();
      const temp = { 'operational-data': res };
      this.mqttService.publish(MqttTopic.Operational, JSON.stringify(temp));
      this.onPollSuccess();
    } catch (e) {
      this.onPollFailure(e);
    } finally {
      this.operationalInFlight = false;
    }
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async every10Sec() {
    if (this.sessionInFlight || !this.canPoll()) return;
    this.sessionInFlight = true;

    try {
      await this.maintenanceService.bumpSession();
    } catch (e) {
      // Reachability is judged by the operational poll; just note it here.
      this.logger.debug(`Session keepalive failed: ${describeError(e)}`);
    } finally {
      this.sessionInFlight = false;
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async everyMin() {
    if (this.minuteInFlight || !this.canPoll()) return;
    this.minuteInFlight = true;

    try {
      await this.publishMinuteData(
        'maintenance-timers',
        MqttTopic.Maintenance,
        async () =>
          (await this.maintenanceService.getMaintenanceTimers()).toObj(),
      );
      await this.publishMinuteData('messages', MqttTopic.Messages, async () =>
        (await this.maintenanceService.getMessages()).toObj(),
      );
      await this.publishMinuteData(
        'operating-hours',
        MqttTopic.OperatingHours,
        async () => (await this.maintenanceService.getOperatingHours()).toObj(),
      );
      await this.publishMinuteData('led-data', MqttTopic.LedData, () =>
        this.maintenanceService.getLedData(),
      );
    } finally {
      this.minuteInFlight = false;
    }
  }

  // Exit when polls have failed for a long time, so Docker's restart policy
  // brings up a fresh process. A backstop: the back-off above should
  // already recover from a compressor outage on its own.
  @Cron(CronExpression.EVERY_30_SECONDS)
  watchdog() {
    if (this.exiting || !this.health.exitAfterMs) return;
    if (!this.mqttService.isEnabled()) return;

    const staleMs = this.health.staleForMs();
    if (staleMs <= this.health.exitAfterMs) return;

    this.exiting = true;
    this.logger.error(
      `No successful compressor poll for ${Math.round(
        staleMs / 1000,
      )}s. Exiting so Docker restarts the service.`,
    );
    // Give the async log transport a moment to flush.
    setTimeout(() => this.exitProcess(1), 1000);
  }

  protected exitProcess(code: number) {
    process.exit(code);
  }

  private async publishMinuteData(
    key: string,
    topic: MqttTopic,
    read: () => Promise<unknown>,
  ) {
    if (!this.canPoll()) return;
    try {
      const data = await read();
      this.mqttService.publish(topic, JSON.stringify({ [key]: data }));
    } catch (e) {
      this.logger.warn(`Failed to read ${key}: ${describeError(e)}`);
    }
  }

  private onPollSuccess() {
    if (this.backoffMs > 0) {
      this.logger.log('Compressor is answering again. Polling resumed.');
    }
    this.backoffMs = 0;
    this.nextPollAt = 0;
    this.health.recordSuccess();
    this.mqttService.setCompressorStatus(true);
  }

  private onPollFailure(e: unknown) {
    const firstFailure = this.backoffMs === 0;
    this.backoffMs = firstFailure
      ? POLL_BACKOFF_BASE_MS
      : Math.min(this.backoffMs * 2, POLL_BACKOFF_MAX_MS);
    this.nextPollAt = Date.now() + this.backoffMs;

    this.health.recordFailure(e);
    this.mqttService.setCompressorStatus(false);

    const message = `Compressor poll failed: ${describeError(e)}. Retrying in ${
      this.backoffMs / 1000
    }s.`;
    if (firstFailure || this.backoffMs === POLL_BACKOFF_MAX_MS) {
      this.logger.warn(message);
    } else {
      this.logger.debug(message);
    }
  }
}
