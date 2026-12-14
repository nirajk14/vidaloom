import React from 'react';
import { CaptionStyle, CaptionStyleSchema } from '../../types/project';
import {
  formatRgba,
  parseColorToRgba,
  rgbaToHex,
  CC_TEXT_PRESETS,
} from '../../utils/colorUtils';

interface CaptionStyleControlsProps {
  style: CaptionStyle;
  onChange: (updated: Partial<CaptionStyle>) => void;
}

const DEFAULTS = CaptionStyleSchema.parse({});

/** Subtitle appearance, in the spirit of a desktop player's subtitle settings. */
export const CaptionStyleControls: React.FC<CaptionStyleControlsProps> = ({
  style: raw,
  onChange,
}) => {
  // Older projects may lack the newer fields
  const style = { ...DEFAULTS, ...raw };
  const textHex = rgbaToHex(parseColorToRgba(style.textColor));
  const outlineHex = rgbaToHex(parseColorToRgba(style.outlineColor));
  const boxRgba = parseColorToRgba(style.backgroundColor);
  const boxOn = style.backgroundOpacity > 0;

  return (
    <div className="caption-style-controls">
      <div className="controls-heading">
        <h4>Subtitle appearance</h4>
        <span className="controls-hint">
          Outlined text at the bottom of the picture, scaled with the video.
          Sizes are for 1080p.
        </span>
        <button
          type="button"
          className="align-btn"
          onClick={() =>
            onChange({ ...DEFAULTS, fontFamily: style.fontFamily })
          }
          title="Restore the default player look"
        >
          Reset
        </button>
      </div>

      <div className="sub-style-grid">
        <Slider
          label="Size"
          value={style.fontSize}
          min={24}
          max={110}
          display={`${style.fontSize}px`}
          onChange={(fontSize) => onChange({ fontSize })}
        />
        <Slider
          label="Outline"
          value={style.outlineWidth}
          min={0}
          max={8}
          step={0.5}
          display={`${style.outlineWidth}px`}
          onChange={(outlineWidth) => onChange({ outlineWidth })}
        />
        <Slider
          label="Shadow"
          value={style.shadowDepth}
          min={0}
          max={8}
          step={0.5}
          display={`${style.shadowDepth}px`}
          onChange={(shadowDepth) => onChange({ shadowDepth })}
        />
        <Slider
          label="Bottom margin"
          value={Math.round(style.marginV * 1000) / 10}
          min={0}
          max={30}
          step={0.5}
          display={`${(style.marginV * 100).toFixed(1)}%`}
          onChange={(pct) => onChange({ marginV: pct / 100 })}
        />

        <div className="sub-style-field">
          <span className="size-label">Text colour</span>
          <div className="preset-chips">
            {CC_TEXT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`preset-chip ${textHex.toLowerCase() === preset.hex ? 'active' : ''}`}
                onClick={() => onChange({ textColor: preset.rgba })}
              >
                <span
                  className="preset-swatch"
                  style={{ backgroundColor: preset.rgba }}
                />
                {preset.label}
              </button>
            ))}
            <input
              type="color"
              value={textHex}
              onChange={(e) =>
                onChange({
                  textColor: formatRgba(parseColorToRgba(e.target.value)),
                })
              }
              className="native-color-picker"
              title="Custom text colour"
            />
          </div>
        </div>

        <div className="sub-style-field">
          <span className="size-label">Outline colour</span>
          <div className="preset-chips">
            <input
              type="color"
              value={outlineHex}
              onChange={(e) =>
                onChange({
                  outlineColor: formatRgba(parseColorToRgba(e.target.value)),
                })
              }
              className="native-color-picker"
              title="Outline colour"
            />
            <label className="sub-style-check">
              <input
                type="checkbox"
                checked={style.bold}
                onChange={(e) => onChange({ bold: e.target.checked })}
              />
              Bold
            </label>
            <label
              className="sub-style-check"
              title="Draw a box behind the text instead of only an outline"
            >
              <input
                type="checkbox"
                checked={boxOn}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? {
                          backgroundColor: 'rgba(0, 0, 0, 0.6)',
                          backgroundOpacity: 0.6,
                        }
                      : {
                          backgroundColor: formatRgba({ ...boxRgba, a: 0 }),
                          backgroundOpacity: 0,
                        }
                  )
                }
              />
              Box
            </label>
            {boxOn && (
              <input
                type="range"
                className="opacity-slider sub-style-box-opacity"
                min={10}
                max={100}
                value={Math.round(style.backgroundOpacity * 100)}
                onChange={(e) => {
                  const a = Number(e.target.value) / 100;
                  onChange({
                    backgroundOpacity: a,
                    backgroundColor: formatRgba({ ...boxRgba, a }),
                  });
                }}
                title={`Box opacity ${Math.round(style.backgroundOpacity * 100)}%`}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const Slider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display: string;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, step = 1, display, onChange }) => (
  <label className="sub-style-field">
    <span className="size-label">
      {label}: <strong>{display}</strong>
    </span>
    <input
      type="range"
      className="opacity-slider"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </label>
);
