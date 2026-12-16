import React from 'react';
import { CaptionCue } from '../../types/caption';
import {
  CaptionStyle,
  CaptionLayer,
  CaptionStyleSchema,
} from '../../types/project';
import { findActiveCuesWithOffset } from '../../engine/timeline/trackOffset';
import { isInSegments } from '../../engine/timeline/segments';
import { applyOpacityToColor } from '../../utils/colorUtils';
import {
  computeSubtitleMetrics,
  outlinedTextCss,
  Rect,
  SubtitlePlacement,
} from '../../engine/captions/subtitleLayout';

interface CaptionLayerProps {
  layer: CaptionLayer;
  cues: CaptionCue[];
  currentTimeInSeconds: number;
  /** The visible video picture (whole canvas when there is no video). */
  picture: Rect;
  /** Main subtitles sit at the bottom; a second concurrent track goes to the top. */
  placement?: SubtitlePlacement;
  styleOverride?: CaptionStyle;
}

const DEFAULT_STYLE = CaptionStyleSchema.parse({});

/**
 * Renders subtitles like a desktop player: outlined, shadowed text, centred near the
 * bottom of the video picture and scaled with it.
 */
export const CaptionLayerComponent: React.FC<CaptionLayerProps> = ({
  layer,
  cues,
  currentTimeInSeconds,
  picture,
  placement = 'bottom',
  styleOverride,
}) => {
  if (!layer.visible) return null;
  // Deleted parts of the track show nothing
  if (!isInSegments(layer.segments, currentTimeInSeconds - (layer.offset ?? 0)))
    return null;

  const activeCues = findActiveCuesWithOffset(
    cues,
    currentTimeInSeconds,
    layer.offset ?? 0
  );
  if (activeCues.length === 0) return null;

  // Older projects may lack the newer style fields
  const style = { ...DEFAULT_STYLE, ...(styleOverride ?? layer.style) };
  const metrics = computeSubtitleMetrics(style, picture);

  const textColor = applyOpacityToColor(style.textColor, style.textOpacity);
  const outlineColor = applyOpacityToColor(
    style.outlineColor,
    style.textOpacity
  );
  const shadowColor = `rgba(0, 0, 0, ${(0.75 * style.textOpacity).toFixed(2)})`;
  const backgroundColor = applyOpacityToColor(
    style.backgroundColor,
    style.backgroundOpacity
  );
  const hasBox = style.backgroundOpacity > 0;
  const scale = metrics.fontSize / Math.max(1, style.fontSize);

  const align = style.textAlign;
  const anchor: React.CSSProperties =
    placement === 'bottom'
      ? {
          bottom: `calc(100% - ${picture.y + picture.height - metrics.marginV}px)`,
        }
      : { top: picture.y + metrics.marginV };

  return (
    <div
      style={{
        position: 'absolute',
        left: picture.x + metrics.marginH,
        width: picture.width - metrics.marginH * 2,
        ...anchor,
        display: 'flex',
        flexDirection: 'column',
        alignItems:
          align === 'left'
            ? 'flex-start'
            : align === 'right'
              ? 'flex-end'
              : 'center',
        textAlign: align,
        opacity: layer.opacity ?? 1,
        pointerEvents: 'none',
        zIndex: 50,
      }}
    >
      {activeCues.map((cue) => (
        <div
          key={cue.id}
          style={{
            fontFamily: style.fontFamily,
            fontWeight: style.bold ? 700 : 400,
            fontSize: metrics.fontSize,
            lineHeight: metrics.lineHeight,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'break-word',
            ...(hasBox
              ? {
                  backgroundColor,
                  padding: `${2 * scale}px ${8 * scale}px`,
                  borderRadius: style.borderRadius * scale,
                }
              : {}),
            ...outlinedTextCss(metrics, textColor, outlineColor, shadowColor),
          }}
        >
          {cue.text}
        </div>
      ))}
    </div>
  );
};
