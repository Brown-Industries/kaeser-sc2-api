import { PollHealthService } from '../health/health.service';
import { MqttService } from '../mqtt/mqtt.service';
import { POLL_BACKOFF_MAX_MS, TaskService } from './task.service';

describe('TaskService', () => {
  const logger = {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as any;

  function buildMqtt() {
    const client = { connected: true, publish: jest.fn() };
    const mqtt = new MqttService(logger);
    (mqtt as any).enabled = true;
    (mqtt as any).topicRoot = 'kaeser-sc2-01/';
    (mqtt as any).mqttClient = client;
    return { mqtt, client };
  }

  function build() {
    const { mqtt, client } = buildMqtt();
    const maintenance = {
      getOperational: jest.fn(),
      bumpSession: jest.fn().mockResolvedValue({}),
      getMaintenanceTimers: jest
        .fn()
        .mockResolvedValue({ toObj: () => ({ t: 1 }) }),
      getMessages: jest.fn().mockResolvedValue({ toObj: () => ({ m: 1 }) }),
      getOperatingHours: jest
        .fn()
        .mockResolvedValue({ toObj: () => ({ h: 1 }) }),
      getLedData: jest.fn().mockResolvedValue({ led: 1 }),
    };
    const health = new PollHealthService();
    health.onApplicationBootstrap();
    const task = new TaskService(mqtt, maintenance as any, health, logger);
    return { task, mqtt, client, maintenance, health };
  }

  const ok = { toObj: () => ({ pressure: 101 }) };
  const unreachable = new Error('Compressor connection error: EHOSTUNREACH');

  function published(client, topic: string) {
    return client.publish.mock.calls.filter(
      ([t]) => t === `kaeser-sc2-01/${topic}`,
    );
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T14:00:00Z'));
    jest.clearAllMocks();
  });

  afterEach(() => jest.useRealTimers());

  it('resumes polling after the controller comes back while MQTT stays connected', async () => {
    const { task, client, maintenance, mqtt, health } = build();

    maintenance.getOperational.mockResolvedValueOnce(ok);
    await task.everySec();
    expect(published(client, 'operational-data')).toHaveLength(1);

    // Controller goes dark for ten minutes; the broker never drops.
    maintenance.getOperational.mockRejectedValue(unreachable);
    for (let s = 0; s < 600; s++) {
      jest.advanceTimersByTime(1000);
      await task.everySec();
      await task.every10Sec();
    }

    expect(mqtt.isActive()).toBe(true);
    expect(mqtt.isCompressorOnline()).toBe(false);
    expect(
      published(client, 'status').map(([, p]) => JSON.parse(p).state),
    ).toEqual(['offline']);
    // Back-off caps the retries rather than hammering the controller every second.
    expect(maintenance.getOperational.mock.calls.length).toBeLessThan(30);
    expect(health.isHealthy(true)).toBe(false);

    // Controller comes back.
    maintenance.getOperational.mockResolvedValue(ok);
    for (let s = 0; s <= POLL_BACKOFF_MAX_MS / 1000; s++) {
      jest.advanceTimersByTime(1000);
      await task.everySec();
    }

    expect(mqtt.isCompressorOnline()).toBe(true);
    expect(
      published(client, 'status').map(([, p]) => JSON.parse(p).state),
    ).toEqual(['offline', 'online']);
    expect(health.isHealthy(true)).toBe(true);
    expect(published(client, 'operational-data').length).toBeGreaterThan(1);

    // Minute data publishes again too.
    await task.everyMin();
    expect(published(client, 'maintenance-timers')).toHaveLength(1);
    expect(published(client, 'led-data')).toHaveLength(1);
  });

  it('does not overlap operational polls while one is still in flight', async () => {
    const { task, maintenance } = build();
    let release: (v: unknown) => void;
    maintenance.getOperational.mockReturnValue(
      new Promise((r) => (release = r)),
    );

    const first = task.everySec();
    await task.everySec();
    await task.everySec();
    expect(maintenance.getOperational).toHaveBeenCalledTimes(1);

    release(ok);
    await first;
  });

  it('keeps publishing the rest of the minute data when one read fails', async () => {
    const { task, client, maintenance } = build();
    maintenance.getMessages.mockRejectedValue(new Error('bad payload'));

    await expect(task.everyMin()).resolves.toBeUndefined();

    expect(published(client, 'maintenance-timers')).toHaveLength(1);
    expect(published(client, 'messages')).toHaveLength(0);
    expect(published(client, 'operating-hours')).toHaveLength(1);
    expect(published(client, 'led-data')).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Failed to read messages: bad payload',
    );
  });

  it('skips polling while the broker is disconnected and resumes on reconnect', async () => {
    const { task, client, maintenance } = build();
    maintenance.getOperational.mockResolvedValue(ok);

    client.connected = false;
    await task.everySec();
    expect(maintenance.getOperational).not.toHaveBeenCalled();

    client.connected = true;
    await task.everySec();
    expect(maintenance.getOperational).toHaveBeenCalledTimes(1);
  });

  it('exits once polls have been stale past HEALTH_EXIT_AFTER_SEC', () => {
    const { task, health } = build();
    const exit = jest
      .spyOn(task as any, 'exitProcess')
      .mockImplementation(() => {});

    jest.advanceTimersByTime(health.exitAfterMs);
    task.watchdog();
    jest.advanceTimersByTime(2000);
    expect(exit).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    task.watchdog();
    jest.advanceTimersByTime(1000);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('never exits when MQTT polling is not configured', () => {
    const { task, mqtt, health } = build();
    (mqtt as any).enabled = false;
    const exit = jest
      .spyOn(task as any, 'exitProcess')
      .mockImplementation(() => {});

    jest.advanceTimersByTime(health.exitAfterMs * 2);
    task.watchdog();
    jest.advanceTimersByTime(2000);
    expect(exit).not.toHaveBeenCalled();
  });
});
