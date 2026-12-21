import { Injectable } from '@nestjs/common';
import { connect, MqttClient } from 'mqtt';
import { Logger } from 'nestjs-pino';
import { EventEmitter } from 'events';

@Injectable()
export class MqttService extends EventEmitter {
  constructor(private readonly logger: Logger) {
    super();
  }

  private enabled = false;
  // Whether the compressor answered the most recent scheduled poll. This is
  // separate from the broker connection: a compressor outage must never stop
  // the scheduled jobs from retrying.
  private compressorOnline = true;

  private mqttClient: MqttClient;
  private topicRoot: string;

  /** True when MQTT is configured, connected or not. */
  isEnabled(): boolean {
    return this.enabled;
  }

  /** True while the client is connected to the broker. */
  isActive(): boolean {
    return !!this.mqttClient?.connected;
  }

  isCompressorOnline(): boolean {
    return this.compressorOnline;
  }

  // onModuleInit() {
  onApplicationBootstrap() {
    const host = process.env.MQTT_HOST;
    const port = process.env.MQTT_PORT || 1883;
    const user = process.env.MQTT_USER;
    const pass = process.env.MQTT_PASS;

    if (!host || !port || !user || !pass || !process.env.MQTT_TOPIC_ROOT) {
      this.logger.error('Missing MQTT config. MQTT is disabled.');
      return;
    }

    this.enabled = true;
    this.topicRoot = process.env.MQTT_TOPIC_ROOT + '/';

    const clientId = `majb_${Math.random().toString(16).slice(3)}`;

    const connectUrl = `mqtt://${host}:${port}`;

    this.mqttClient = connect(connectUrl, {
      clientId,
      clean: true,
      keepalive: 60,
      connectTimeout: 4000,
      username: process.env.MQTT_USER,
      password: process.env.MQTT_PASS,
      reconnectPeriod: 1000,
      will: {
        topic: this.topicRoot + 'status',
        payload: Buffer.from(JSON.stringify({ state: 'offline' })),
        qos: 1,
        retain: true,
      },
    });

    this.mqttClient.on('connect', () => {
      this.logger.log('Connected to MQTT');
      this.emit('connected');
      this.publishStatus();
    });

    this.mqttClient.on('offline', () => {
      this.logger.warn('MQTT connection lost. Reconnecting.');
    });

    this.mqttClient.on('error', (error) => {
      this.logger.error(`MQTT error: ${error}`);
    });
  }

  /**
   * Records whether the compressor is answering and publishes the retained
   * status topic when that changes. Does not affect the broker connection.
   */
  setCompressorStatus(online: boolean) {
    if (online === this.compressorOnline) return;
    this.compressorOnline = online;
    this.publishStatus();
  }

  private publishStatus() {
    if (!this.isActive()) return;
    this.mqttClient.publish(
      this.topicRoot + 'status',
      JSON.stringify({ state: this.compressorOnline ? 'online' : 'offline' }),
      { qos: 1, retain: true },
    );
  }

  // Method to subscribe to a topic and provide a callback
  subscribeToTopic(topic: string, callback: (payload: any) => void): void {
    if (this.isActive()) {
      this.mqttClient.subscribe(topic, (err) => {
        if (err) {
          this.logger.error(`Failed to subscribe to topic ${topic}: ${err}`);
        } else {
          this.logger.log(`Successfully subscribed to topic ${topic}`);
        }
      });

      this.mqttClient.on('message', (topicName, message) => {
        if (topicName === topic) {
          callback(message.toString());
        }
      });
    } else {
      this.logger.warn(
        'Attempted to subscribe while MQTT client is inactive or not initialized.',
      );
    }
  }

  publish(subTopic: string, payload: string): string {
    if (!this.isActive()) return 'MQTT is disabled';
    const topic = this.topicRoot + subTopic;
    this.mqttClient.publish(topic, payload, { qos: 1, retain: true });
    return `Publishing to ${topic}`;
  }
}
