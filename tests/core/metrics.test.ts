import { describe, it, expect, beforeEach } from 'vitest';
import { metrics } from '../../src/core/metrics.js';

describe('MetricsCollector', () => {
  beforeEach(() => {
    metrics.reset();
  });

  // -------------------------------------------------------------------------
  // Counters
  // -------------------------------------------------------------------------

  describe('counters', () => {
    it('should register and increment a counter', () => {
      metrics.registerCounter('test_counter', 'A test counter');
      metrics.increment('test_counter', 'success');
      metrics.increment('test_counter', 'success');
      metrics.increment('test_counter', 'error');

      const snap = metrics.getSnapshot();
      expect(snap.counters.test_counter).toBeDefined();
      expect(snap.counters.test_counter.labels.success).toBe(2);
      expect(snap.counters.test_counter.labels.error).toBe(1);
    });

    it('should auto-register counter on increment if not registered', () => {
      metrics.increment('auto_counter', 'total', 5);

      const snap = metrics.getSnapshot();
      expect(snap.counters.auto_counter).toBeDefined();
      expect(snap.counters.auto_counter.labels.total).toBe(5);
    });

    it('should use default label "total" when none provided', () => {
      metrics.increment('simple_counter');

      const snap = metrics.getSnapshot();
      expect(snap.counters.simple_counter.labels.total).toBe(1);
    });

    it('should not re-register an existing counter', () => {
      metrics.registerCounter('dup', 'First');
      metrics.increment('dup', 'x', 10);
      metrics.registerCounter('dup', 'Second'); // should be no-op

      const snap = metrics.getSnapshot();
      expect(snap.counters.dup.help).toBe('First');
      expect(snap.counters.dup.labels.x).toBe(10);
    });
  });

  // -------------------------------------------------------------------------
  // Histograms
  // -------------------------------------------------------------------------

  describe('histograms', () => {
    it('should register and observe values', () => {
      metrics.registerHistogram('test_hist', 'A test histogram');
      metrics.observe('test_hist', 0.03);
      metrics.observe('test_hist', 0.5);
      metrics.observe('test_hist', 2.0);

      const snap = metrics.getSnapshot();
      const hist = snap.histograms.test_hist;
      expect(hist).toBeDefined();
      expect(hist.count).toBe(3);
      expect(hist.sum).toBeCloseTo(2.53);
    });

    it('should auto-register histogram on observe if not registered', () => {
      metrics.observe('auto_hist', 1.0);

      const snap = metrics.getSnapshot();
      expect(snap.histograms.auto_hist).toBeDefined();
      expect(snap.histograms.auto_hist.count).toBe(1);
    });

    it('should populate correct buckets', () => {
      metrics.registerHistogram('bucket_test', 'Bucket test');
      metrics.observe('bucket_test', 0.005); // <= 0.01
      metrics.observe('bucket_test', 100);   // exceeds all buckets

      const snap = metrics.getSnapshot();
      const buckets = snap.histograms.bucket_test.buckets;
      // First bucket (le=0.01) should have count 1
      expect(buckets[0].count).toBe(1);
      // Last bucket should still have count 1 (100 exceeds it)
      expect(buckets[buckets.length - 1].count).toBe(1);
      expect(snap.histograms.bucket_test.count).toBe(2);
    });

    it('should support custom bucket boundaries', () => {
      metrics.registerHistogram('custom_buckets', 'Custom', [1, 5, 10]);
      metrics.observe('custom_buckets', 3);

      const snap = metrics.getSnapshot();
      const buckets = snap.histograms.custom_buckets.buckets;
      expect(buckets).toHaveLength(3);
      expect(buckets[0].le).toBe(1);
      expect(buckets[0].count).toBe(0); // 3 > 1
      expect(buckets[1].le).toBe(5);
      expect(buckets[1].count).toBe(1); // 3 <= 5
    });

    it('should not re-register an existing histogram', () => {
      metrics.registerHistogram('dup_hist', 'First', [1, 5]);
      metrics.observe('dup_hist', 2);
      metrics.registerHistogram('dup_hist', 'Second', [10, 20]); // no-op

      const snap = metrics.getSnapshot();
      expect(snap.histograms.dup_hist.help).toBe('First');
      expect(snap.histograms.dup_hist.buckets).toHaveLength(2);
    });
  });

  // -------------------------------------------------------------------------
  // Timer
  // -------------------------------------------------------------------------

  describe('startTimer', () => {
    it('should record elapsed time', () => {
      metrics.registerHistogram('timer_test', 'Timer test');
      const stop = metrics.startTimer('timer_test');

      // Small delay to ensure non-zero
      const duration = stop();
      expect(duration).toBeGreaterThanOrEqual(0);

      const snap = metrics.getSnapshot();
      expect(snap.histograms.timer_test.count).toBe(1);
      expect(snap.histograms.timer_test.sum).toBeGreaterThanOrEqual(0);
    });
  });

  // -------------------------------------------------------------------------
  // Snapshot
  // -------------------------------------------------------------------------

  describe('getSnapshot', () => {
    it('should return independent copy of data', () => {
      metrics.registerCounter('snap_counter', 'Snap');
      metrics.increment('snap_counter', 'a', 1);

      const snap1 = metrics.getSnapshot();
      metrics.increment('snap_counter', 'a', 10);
      const snap2 = metrics.getSnapshot();

      expect(snap1.counters.snap_counter.labels.a).toBe(1);
      expect(snap2.counters.snap_counter.labels.a).toBe(11);
    });

    it('should include uptime_seconds', () => {
      const snap = metrics.getSnapshot();
      expect(snap.uptime_seconds).toBeGreaterThanOrEqual(0);
    });
  });

  // -------------------------------------------------------------------------
  // Prometheus format
  // -------------------------------------------------------------------------

  describe('toPrometheus', () => {
    it('should format counters as Prometheus text', () => {
      metrics.registerCounter('prom_counter', 'Prom help text');
      metrics.increment('prom_counter', 'ok', 42);

      const output = metrics.toPrometheus();
      expect(output).toContain('# HELP prom_counter Prom help text');
      expect(output).toContain('# TYPE prom_counter counter');
      expect(output).toContain('prom_counter{label="ok"} 42');
    });

    it('should format histograms as Prometheus text', () => {
      metrics.registerHistogram('prom_hist', 'Hist help', [1, 5]);
      metrics.observe('prom_hist', 3);

      const output = metrics.toPrometheus();
      expect(output).toContain('# HELP prom_hist Hist help');
      expect(output).toContain('# TYPE prom_hist histogram');
      expect(output).toContain('prom_hist_bucket{le="1"} 0');
      expect(output).toContain('prom_hist_bucket{le="5"} 1');
      expect(output).toContain('prom_hist_bucket{le="+Inf"} 1');
      expect(output).toContain('prom_hist_sum 3');
      expect(output).toContain('prom_hist_count 1');
    });

    it('should include uptime gauge', () => {
      const output = metrics.toPrometheus();
      expect(output).toContain('# HELP uptime_seconds');
      expect(output).toContain('# TYPE uptime_seconds gauge');
      expect(output).toContain('uptime_seconds');
    });

    it('should end with a newline', () => {
      const output = metrics.toPrometheus();
      expect(output.endsWith('\n')).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Reset
  // -------------------------------------------------------------------------

  describe('reset', () => {
    it('should clear all counters and histograms', () => {
      metrics.registerCounter('to_clear', 'Test');
      metrics.increment('to_clear', 'x', 100);
      metrics.registerHistogram('to_clear_hist', 'Test');
      metrics.observe('to_clear_hist', 5);

      metrics.reset();

      const snap = metrics.getSnapshot();
      expect(Object.keys(snap.counters)).toHaveLength(0);
      expect(Object.keys(snap.histograms)).toHaveLength(0);
    });
  });
});
