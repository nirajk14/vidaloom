#pragma once

#include "model/Project.h"

#include <QTreeWidget>

namespace vl {

/**
 * The project's tracks in the web app's sections (Video, Audio, Subtitles), in row
 * order. Read-only for now; the timeline (D4) is where tracks get edited.
 */
class TrackList : public QTreeWidget
{
    Q_OBJECT

public:
    explicit TrackList(QWidget *parent = nullptr);

    void setProject(const Project &project);
};

} // namespace vl
