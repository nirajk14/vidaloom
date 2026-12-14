import { describe, expect, it } from 'vitest';
import {
  computeSubtitleMetrics,
  getPictureRect,
  outlinedTextCss,
} from '../src/engine/captions/subtitleLayout';
import { CaptionStyleSchema } from '../src/types/project';

const defaults = CaptionStyleSchema.parse({});

describe('subtitle layout', () => {
  it('defaults to a desktop-player look: outlined, no box, bottom margin', () => {
    expect(defaults).toMatchObject({
      bold: true,
      outlineWidth: 3,
      shadowDepth: 2,
      backgroundOpacity: 0,
    });
    expect(defaults.marginV).toBeGreaterThan(0.03);
  });

  it('finds the picture of a contained video (pillarbox and letterbox)', () => {
    const canvas = { x: 0, y: 0, width: 1920, height: 1080 };
    expect(getPictureRect(canvas, 1440, 1080)).toEqual({
      x: 240,
      y: 0,
      width: 1440,
      height: 1080,
    });
    const vertical = { x: 0, y: 0, width: 1080, height: 1920 };
    expect(getPictureRect(vertical, 1920, 1080)).toEqual({
      x: 0,
      y: 656.25,
      width: 1080,
      height: 607.5,
    });
    expect(getPictureRect(canvas)).toBe(canvas); // unknown size: whole box
  });

  it('scales text, outline, shadow and margin with the picture height', () => {
    const at1080 = computeSubtitleMetrics(defaults, {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    const at540 = computeSubtitleMetrics(defaults, {
      x: 0,
      y: 0,
      width: 960,
      height: 540,
    });
    expect(at1080.fontSize).toBe(54);
    expect(at540.fontSize).toBe(27);
    expect(at540.outline).toBe(at1080.outline / 2);
    expect(at540.shadow).toBe(at1080.shadow / 2);
    expect(at540.marginV).toBeCloseTo(at1080.marginV / 2);
  });

  it('draws the outline under the fill so glyphs keep their weight', () => {
    const css = outlinedTextCss(
      computeSubtitleMetrics(defaults, {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      }),
      'white',
      'black',
      'rgba(0,0,0,0.75)'
    );
    expect(css).toMatchObject({
      paintOrder: 'stroke fill',
      WebkitTextStroke: '6.00px black',
    });
    expect(css.textShadow).toContain('2.00px 2.00px');
    const none = outlinedTextCss(
      computeSubtitleMetrics(
        { ...defaults, outlineWidth: 0, shadowDepth: 0 },
        { x: 0, y: 0, width: 10, height: 1080 }
      ),
      'white',
      'black',
      'black'
    );
    expect(none.WebkitTextStroke).toBeUndefined();
    expect(none.textShadow).toBeUndefined();
  });
});
