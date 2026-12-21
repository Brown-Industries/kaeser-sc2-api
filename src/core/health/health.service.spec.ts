import { PollHealthService } from './health.service';

describe('PollHealthService', () => {
  const t0 = new Date('2026-12-21T14:00:00Z').getTime();

  function build() {
    const health = new PollHealthService();
    (health as any).startedAt = t0;
    return health;
  }

  it('is healthy within the window after startup and stale after it', () => {
    const health = build();
    expect(health.isHealthy(true, t0 + health.staleAfterMs)).toBe(true);
    expect(health.isHealthy(true, t0 + health.staleAfterMs + 1)).toBe(false);
  });

  it('is always healthy when polling is not configured', () => {
    const health = build();
    expect(health.isHealthy(false, t0 + health.staleAfterMs * 10)).toBe(true);
  });

  it('measures staleness from the last good poll and reports failures', () => {
    const health = build();
    health.recordSuccess(t0 + 60_000);
    health.recordFailure(new Error('EHOSTUNREACH'), t0 + 61_000);
    health.recordFailure(new Error('EHOSTUNREACH'), t0 + 62_000);

    const snap = health.snapshot(true, t0 + 120_000);
    expect(snap).toMatchObject({
      healthy: true,
      secondsSinceLastSuccess: 60,
      consecutiveFailures: 2,
      lastError: 'EHOSTUNREACH',
      lastSuccessAt: '2026-12-21T14:01:00.000Z',
    });

    health.recordSuccess(t0 + 130_000);
    expect(health.snapshot(true, t0 + 130_000)).toMatchObject({
      consecutiveFailures: 0,
      lastError: null,
    });
  });
});
