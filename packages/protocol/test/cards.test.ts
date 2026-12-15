import { describe, expect, it } from 'vitest';
import { Card } from '../src/index.js';
import { briefCard, prototypeCard, prototypeContent, tasksCard } from './fixtures.js';

describe('cards', () => {
  it('parses all three card types', () => {
    const brief = Card.parse(briefCard);
    const prototype = Card.parse(prototypeCard);
    const tasks = Card.parse(tasksCard);

    expect(brief.type).toBe('brief');
    expect(prototype.type).toBe('prototype');
    expect(tasks.type).toBe('tasks');
    if (prototype.type === 'prototype') {
      expect(prototype.lastCheckRunId).toBe('run_0001');
      expect(prototype.checkBar).toHaveLength(2);
    }
    if (tasks.type === 'tasks') {
      expect(tasks.rows[1]?.owner?.kind).toBe('agent');
    }
  });

  it('rejects an unknown card type', () => {
    expect(Card.safeParse({ ...briefCard, type: 'gantt' }).success).toBe(false);
  });

  it('rejects NaN and Infinity coordinates', () => {
    expect(Card.safeParse({ ...briefCard, x: Number.NaN }).success).toBe(false);
    expect(Card.safeParse({ ...briefCard, y: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(Card.safeParse({ ...briefCard, width: Number.NEGATIVE_INFINITY }).success).toBe(false);
  });

  it('rejects a brief card carrying prototype fields', () => {
    expect(Card.safeParse({ ...briefCard, source: prototypeContent.source }).success).toBe(false);
  });
});
