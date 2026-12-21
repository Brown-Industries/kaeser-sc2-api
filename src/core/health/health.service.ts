import { Injectable, OnApplicationBootstrap } from '@nestjs/common';

function envSeconds(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export interface PollHealthSnapshot {
  healthy: boolean;
  secondsSinceLastSuccess: number;
  staleAfterSeconds: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
}

/**
 * Tracks whether scheduled compressor polls are succeeding. The scheduled
 * polls only run when MQTT is configured, so callers pass `pollingEnabled`
 * when asking whether the service is healthy.
 */
@Injectable()
export class PollHealthService implements OnApplicationBootstrap {
  /** Seconds without a good poll before the health endpoint reports 503. */
  readonly staleAfterMs = envSeconds('HEALTH_STALE_AFTER_SEC', 300) * 1000;
  /** Seconds without a good poll before the process exits (0 disables). */
  readonly exitAfterMs = envSeconds('HEALTH_EXIT_AFTER_SEC', 900) * 1000;

  private startedAt = Date.now();
  private lastSuccessAt: number | null = null;
  private lastFailureAt: number | null = null;
  private lastError: string | null = null;
  private consecutiveFailures = 0;

  // Runs after every onModuleInit, so the wait for the compressor in
  // WarmupService does not count against the staleness window.
  onApplicationBootstrap() {
    this.startedAt = Date.now();
  }

  recordSuccess(now = Date.now()) {
    this.lastSuccessAt = now;
    this.consecutiveFailures = 0;
    this.lastError = null;
  }

  recordFailure(error: unknown, now = Date.now()) {
    this.lastFailureAt = now;
    this.consecutiveFailures++;
    this.lastError = describeError(error);
  }

  staleForMs(now = Date.now()): number {
    return now - (this.lastSuccessAt ?? this.startedAt);
  }

  isHealthy(pollingEnabled: boolean, now = Date.now()): boolean {
    return !pollingEnabled || this.staleForMs(now) <= this.staleAfterMs;
  }

  snapshot(pollingEnabled: boolean, now = Date.now()): PollHealthSnapshot {
    return {
      healthy: this.isHealthy(pollingEnabled, now),
      secondsSinceLastSuccess: Math.round(this.staleForMs(now) / 1000),
      staleAfterSeconds: this.staleAfterMs / 1000,
      lastSuccessAt: toIso(this.lastSuccessAt),
      lastFailureAt: toIso(this.lastFailureAt),
      consecutiveFailures: this.consecutiveFailures,
      lastError: this.lastError,
    };
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function toIso(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}
