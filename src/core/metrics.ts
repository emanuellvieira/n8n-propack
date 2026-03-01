// ---------------------------------------------------------------------------
// In-memory metrics collector
// ---------------------------------------------------------------------------

export interface Counter {
  name: string;
  help: string;
  labels: Record<string, number>;
}

export interface HistogramBucket {
  le: number;
  count: number;
}

export interface Histogram {
  name: string;
  help: string;
  count: number;
  sum: number;
  buckets: HistogramBucket[];
}

export interface MetricsSnapshot {
  counters: Record<string, Counter>;
  histograms: Record<string, Histogram>;
  uptime_seconds: number;
}

const DEFAULT_HISTOGRAM_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

// ---------------------------------------------------------------------------
// Metrics singleton
// ---------------------------------------------------------------------------

class MetricsCollector {
  private readonly counters = new Map<string, Counter>();
  private readonly histograms = new Map<string, Histogram>();
  private readonly startTime = Date.now();

  // -----------------------------------------------------------------------
  // Counter
  // -----------------------------------------------------------------------

  registerCounter(name: string, help: string): void {
    if (!this.counters.has(name)) {
      this.counters.set(name, { name, help, labels: {} });
    }
  }

  increment(name: string, label = 'total', amount = 1): void {
    let counter = this.counters.get(name);
    if (!counter) {
      counter = { name, help: name, labels: {} };
      this.counters.set(name, counter);
    }
    counter.labels[label] = (counter.labels[label] ?? 0) + amount;
  }

  // -----------------------------------------------------------------------
  // Histogram
  // -----------------------------------------------------------------------

  registerHistogram(name: string, help: string, buckets?: number[]): void {
    if (!this.histograms.has(name)) {
      const b = (buckets ?? DEFAULT_HISTOGRAM_BUCKETS).map((le) => ({ le, count: 0 }));
      this.histograms.set(name, { name, help, count: 0, sum: 0, buckets: b });
    }
  }

  observe(name: string, value: number): void {
    let histogram = this.histograms.get(name);
    if (!histogram) {
      const b = DEFAULT_HISTOGRAM_BUCKETS.map((le) => ({ le, count: 0 }));
      histogram = { name, help: name, count: 0, sum: 0, buckets: b };
      this.histograms.set(name, histogram);
    }
    histogram.count++;
    histogram.sum += value;
    for (const bucket of histogram.buckets) {
      if (value <= bucket.le) {
        bucket.count++;
      }
    }
  }

  /** Start a timer, returns a function that records the duration in seconds. */
  startTimer(histogramName: string): () => number {
    const start = performance.now();
    return () => {
      const duration = (performance.now() - start) / 1_000;
      this.observe(histogramName, duration);
      return duration;
    };
  }

  // -----------------------------------------------------------------------
  // Snapshot
  // -----------------------------------------------------------------------

  getSnapshot(): MetricsSnapshot {
    const counters: Record<string, Counter> = {};
    for (const [name, counter] of this.counters) {
      counters[name] = { ...counter, labels: { ...counter.labels } };
    }
    const histograms: Record<string, Histogram> = {};
    for (const [name, histogram] of this.histograms) {
      histograms[name] = {
        ...histogram,
        buckets: histogram.buckets.map((b) => ({ ...b })),
      };
    }
    return {
      counters,
      histograms,
      uptime_seconds: (Date.now() - this.startTime) / 1_000,
    };
  }

  // -----------------------------------------------------------------------
  // Prometheus format
  // -----------------------------------------------------------------------

  toPrometheus(): string {
    const lines: string[] = [];

    for (const counter of this.counters.values()) {
      lines.push(`# HELP ${counter.name} ${counter.help}`);
      lines.push(`# TYPE ${counter.name} counter`);
      for (const [label, value] of Object.entries(counter.labels)) {
        lines.push(`${counter.name}{label="${label}"} ${value}`);
      }
    }

    for (const histogram of this.histograms.values()) {
      lines.push(`# HELP ${histogram.name} ${histogram.help}`);
      lines.push(`# TYPE ${histogram.name} histogram`);
      for (const bucket of histogram.buckets) {
        lines.push(`${histogram.name}_bucket{le="${bucket.le}"} ${bucket.count}`);
      }
      lines.push(`${histogram.name}_bucket{le="+Inf"} ${histogram.count}`);
      lines.push(`${histogram.name}_sum ${histogram.sum}`);
      lines.push(`${histogram.name}_count ${histogram.count}`);
    }

    lines.push(`# HELP uptime_seconds Process uptime in seconds`);
    lines.push(`# TYPE uptime_seconds gauge`);
    lines.push(`uptime_seconds ${((Date.now() - this.startTime) / 1_000).toFixed(1)}`);

    return lines.join('\n') + '\n';
  }

  /** Reset all metrics. Useful for testing. */
  reset(): void {
    this.counters.clear();
    this.histograms.clear();
  }
}

// Singleton instance
export const metrics = new MetricsCollector();

// Register well-known metrics
metrics.registerCounter('sync_total', 'Total syncs performed');
metrics.registerCounter('sync_errors_total', 'Total sync failures');
metrics.registerHistogram('sync_duration_seconds', 'Sync duration in seconds');
metrics.registerCounter('queue_jobs_total', 'Total jobs by status');
metrics.registerHistogram('queue_job_duration_seconds', 'Job processing duration in seconds');
metrics.registerCounter('api_requests_total', 'Total API requests by method and path');
