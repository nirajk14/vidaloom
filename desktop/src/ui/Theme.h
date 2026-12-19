#pragma once

// The editor's look: a dark theme and one colour per kind of track, used the same way
// in the Files panel, the timeline and the inspector.

#include "model/Project.h"

#include <QColor>
#include <QIcon>

class QApplication;

namespace vl::theme {

void apply(QApplication &app);

QColor accent();
QColor panel(); // panel background
QColor panelAlt(); // headers, rulers
QColor border();
QColor text();
QColor textDim();
QColor danger();

QColor colorFor(AssetType type);
QColor colorFor(LayerType type);
QColor colorFor(TrackKind kind);

/** A small rounded badge with a letter (V, A, S...), in the kind's colour. */
QIcon badge(const QString &letter, const QColor &color);
QIcon iconFor(AssetType type);
QIcon iconFor(TrackKind kind);

/** Mime type for dragging a file (or one of its streams) from the Files panel. */
inline constexpr char kAssetMime[] = "application/x-vidaloom-asset";

} // namespace vl::theme
