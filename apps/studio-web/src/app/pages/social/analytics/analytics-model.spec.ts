import type { MetricCell } from '../../../models/social-engine.models';
import { barPercent, formatValue, metricColumns, statusTag } from './analytics-model';

const cell = (value: number | null, status: MetricCell['status'], samples = 5): MetricCell => ({ value, status, samples });

describe('social analytics model', () => {
  it('never turns an unknown figure into a number', () => {
    expect(formatValue('reach', cell(null, 'unavailable', 0))).toBeNull();
    expect(formatValue('reach', cell(0, 'unavailable', 0))).toBeNull();
    expect(formatValue('reach', undefined)).toBeNull();
    expect(statusTag(cell(null, 'unavailable'))).toBe('No disponible');
    expect(statusTag(cell(3, 'insufficient_data'))).toBe('Datos insuficientes');
    expect(statusTag(cell(3, 'estimated'))).toBe('Estimado');
    expect(statusTag(cell(3, 'measured'))).toBeNull();
  });

  it('keeps a real zero and shows the rate as a percentage', () => {
    expect(formatValue('likes', cell(0, 'measured'))).toBe('0');
    expect(formatValue('engagement_rate', cell(0.034, 'measured'))).toContain('3,4');
  });

  it('orders known metrics first and keeps unknown ones', () => {
    expect(metricColumns([{ metrics: { zzz: cell(1, 'measured'), likes: cell(1, 'measured'), impressions: cell(1, 'measured') } }])).toEqual(['impressions', 'likes', 'zzz']);
  });

  it('scales bars against the largest known figure and leaves unknown ones without a bar', () => {
    const groups = [{ metrics: { likes: cell(10, 'measured') } }, { metrics: { likes: cell(5, 'measured') } }, { metrics: { likes: cell(null, 'unavailable') } }];
    expect([0, 1, 2].map((i) => barPercent('likes', groups, i))).toEqual([100, 50, null]);
  });
});
