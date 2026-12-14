import React from 'react';

interface BackgroundLayerProps {
  width: number;
  height: number;
  /** Shown in the middle, e.g. "No video preview available". */
  message?: string;
}

/** Black screen shown when no video is visible (audio or subtitles only). */
export const BackgroundLayerComponent: React.FC<BackgroundLayerProps> = ({
  width,
  height,
  message,
}) => (
  <div
    style={{
      position: 'absolute',
      top: 0,
      left: 0,
      width,
      height,
      backgroundColor: '#000000',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    }}
  >
    {message && (
      <span
        style={{
          color: 'rgba(255, 255, 255, 0.45)',
          fontFamily: 'system-ui, sans-serif',
          fontSize: height * 0.035,
          letterSpacing: '0.02em',
        }}
      >
        {message}
      </span>
    )}
  </div>
);
