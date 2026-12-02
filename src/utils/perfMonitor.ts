// Lightweight, zero-PII performance telemetry utility using browser Performance APIs
export interface PerfSample {
  name: string;
  durationMs: number;
  recordedAt: string;
  meta?: Record<string, string | number | boolean>;
}

const MAX_SAMPLES = 150;

class PerfMonitor {
  private marks: Map<string, number> = new Map();
  private samples: PerfSample[] = [];
  private latestByMetric: Map<string, PerfSample> = new Map();

  private now(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  public start(name: string): void {
    this.marks.set(name, this.now());
    try {
      if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
        performance.mark(`gp:${name}:start`);
      }
    } catch {
      // Ignore environments without performance.mark
    }
  }

  public end(name: string, meta?: Record<string, string | number | boolean>): number {
    const startedAt = this.marks.get(name);
    const durationMs = startedAt !== undefined ? Math.max(0, Math.round((this.now() - startedAt) * 100) / 100) : 0;
    this.marks.delete(name);

    try {
      if (typeof performance !== 'undefined' && typeof performance.measure === 'function') {
        performance.mark(`gp:${name}:end`);
        performance.measure(`gp:${name}`, `gp:${name}:start`, `gp:${name}:end`);
      }
    } catch {
      // Ignore if mark missing
    }

    const sample: PerfSample = {
      name,
      durationMs,
      recordedAt: new Date().toISOString(),
      meta,
    };

    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }
    this.latestByMetric.set(name, sample);
    return durationMs;
  }

  public record(name: string, durationMs: number, meta?: Record<string, string | number | boolean>): void {
    const sample: PerfSample = {
      name,
      durationMs: Math.max(0, Math.round(durationMs * 100) / 100),
      recordedAt: new Date().toISOString(),
      meta,
    };
    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }
    this.latestByMetric.set(name, sample);
  }

  public async measureAsync<T>(
    name: string,
    fn: () => Promise<T>,
    meta?: Record<string, string | number | boolean>
  ): Promise<T> {
    this.start(name);
    try {
      return await fn();
    } finally {
      this.end(name, meta);
    }
  }

  public getReport(): {
    latest: Record<string, PerfSample>;
    samples: PerfSample[];
    navigationTiming?: {
      domContentLoadedMs: number;
      loadEventMs: number;
      ttfbMs: number;
    };
  } {
    const latest: Record<string, PerfSample> = {};
    this.latestByMetric.forEach((val, key) => {
      latest[key] = val;
    });

    let navigationTiming:
      | { domContentLoadedMs: number; loadEventMs: number; ttfbMs: number }
      | undefined;
    try {
      if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
        const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
        if (navEntries && navEntries.length > 0) {
          const nav = navEntries[0];
          navigationTiming = {
            domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
            loadEventMs: Math.round(nav.loadEventEnd - nav.startTime),
            ttfbMs: Math.round(nav.responseStart - nav.requestStart),
          };
        }
      }
    } catch {
      // Ignore
    }

    return {
      latest,
      samples: [...this.samples],
      navigationTiming,
    };
  }

  public clear(): void {
    this.marks.clear();
    this.samples = [];
    this.latestByMetric.clear();
  }
}

export const perfMonitor = new PerfMonitor();
