/**
 * Desktop-player style subtitle layout (VLC / MPC-HC / mpv): subtitles are laid out
 * relative to the visible video picture, not the whole canvas, so they keep the same
 * proportions at any output size or aspect ratio. Font size, outline, shadow and margins
 * are given in pixels of a 1080-pixel-tall picture and scaled with the picture height.
 */
import { CaptionStyle } from '../../types/project';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Reference picture height the style values are expressed in. */
export const SUBTITLE_REFERENCE_HEIGHT = 1080;

/**
 * Where a video shows inside its box with `object-fit: contain`. Without known video
 * dimensions the whole box is assumed to be the picture.
 */
export function getPictureRect(
  box: Rect,
  videoWidth?: number,
  videoHeight?: number
): Rect {
  if (!videoWidth || !videoHeight || box.width <= 0 || box.height <= 0)
    return box;
  const scale = Math.min(box.width / videoWidth, box.height / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

export type SubtitlePlacement = 'bottom' | 'top';

export interface SubtitleMetrics {
  fontSize: number;
  /** Visible outline thickness around each glyph. */
  outline: number;
  /** Drop-shadow offset. */
  shadow: number;
  /** Distance between the picture edge and the nearest text line. */
  marginV: number;
  /** Left/right safe margin; lines wrap inside it. */
  marginH: number;
  lineHeight: number;
}

export function computeSubtitleMetrics(
  style: Pick<
    CaptionStyle,
    'fontSize' | 'outlineWidth' | 'shadowDepth' | 'marginV'
  >,
  picture: Rect
): SubtitleMetrics {
  const scale = picture.height / SUBTITLE_REFERENCE_HEIGHT;
  const fontSize = Math.max(10, style.fontSize * scale);
  return {
    fontSize,
    outline: style.outlineWidth * scale,
    shadow: style.shadowDepth * scale,
    marginV: style.marginV * picture.height,
    marginH: picture.width * 0.05,
    lineHeight: 1.22,
  };
}

/**
 * CSS for outlined text. The stroke is painted under the fill (`paint-order`), so the
 * glyph keeps its full weight and the visible outline is half the stroke width.
 */
export function outlinedTextCss(
  metrics: SubtitleMetrics,
  textColor: string,
  outlineColor: string,
  shadowColor: string
): Record<string, string | number> {
  const css: Record<string, string | number> = {
    color: textColor,
    paintOrder: 'stroke fill',
  };
  if (metrics.outline > 0) {
    css.WebkitTextStroke = `${(metrics.outline * 2).toFixed(2)}px ${outlineColor}`;
  }
  if (metrics.shadow > 0) {
    const d = metrics.shadow.toFixed(2);
    css.textShadow = `${d}px ${d}px ${(metrics.shadow * 0.75).toFixed(2)}px ${shadowColor}`;
  }
  return css;
}
