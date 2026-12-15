import { describe, expect, it } from 'vitest';
import { CheckId, type PrototypeContent } from '@kiln/protocol';
import { parameterizeWidth, VARIANT_PARAMS } from './fork';

function prototype(css: string): PrototypeContent {
  return {
    type: 'prototype',
    title: 'Fork me',
    viewport: 'desktop',
    source: { html: '<main class="card"></main>', css, js: '' },
    checkBar: [
      {
        kind: 'overflow',
        checkId: CheckId.parse('chk_ovf01'),
        label: 'No overflow',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
    ],
  };
}

describe('parameterizeWidth', () => {
  it('turns a fixed card width into the loop placeholder', () => {
    const fork = parameterizeWidth(prototype('.card { width: 560px; padding: 32px; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
    expect(fork.source.css).toContain('padding: 32px');
  });

  it('leaves an already-parameterized source untouched', () => {
    const source = '.card { width: {{cardWidth}}px; }';
    expect(parameterizeWidth(prototype(source)).source.css).toBe(source);
  });

  it('leaves a card with no width declaration alone', () => {
    const source = '.card { padding: 32px; }';
    expect(parameterizeWidth(prototype(source)).source.css).toBe(source);
  });

  it('does not touch widths outside the card rule', () => {
    const fork = parameterizeWidth(prototype('.hero { width: 900px; } .card { width: 560px; }'));
    expect(fork.source.css).toContain('.hero { width: 900px; }');
    expect(fork.source.css).toContain('.card { width: {{cardWidth}}px; }');
  });

  it('parameterizes a fluid card width too, so variants still differ', () => {
    const fork = parameterizeWidth(prototype('.card { width: 100%; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
  });

  it('drops the old max-width cap so declared and rendered width agree', () => {
    const fork = parameterizeWidth(prototype('.card { width: 100%; max-width: 560px; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
    expect(fork.source.css).not.toContain('max-width');
  });

  it('keeps html and js intact', () => {
    const fork = parameterizeWidth(prototype('.card { width: 560px; }'));
    expect(fork.source.html).toBe('<main class="card"></main>');
    expect(fork.source.js).toBe('');
  });
});

describe('VARIANT_PARAMS', () => {
  it('races widths that straddle the 390px overflow viewport', () => {
    const widths = VARIANT_PARAMS.map((candidate) => candidate.params['cardWidth']);
    expect(widths.some((width) => Number(width) <= 390)).toBe(true);
    expect(widths.some((width) => Number(width) > 390)).toBe(true);
  });

  it('gives every variant a distinct label and width', () => {
    const labels = new Set(VARIANT_PARAMS.map((candidate) => candidate.label));
    const widths = new Set(VARIANT_PARAMS.map((candidate) => candidate.params['cardWidth']));
    expect(labels.size).toBe(VARIANT_PARAMS.length);
    expect(widths.size).toBe(VARIANT_PARAMS.length);
  });
});
