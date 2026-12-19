#pragma once

#include "model/Project.h"

#include <QTreeWidget>
#include <QWidget>

class QLabel;

namespace vl {

class FilesTree;

/**
 * The project's files, like an IDE's file tree: one row per file, with the streams
 * inside a video beneath it. Files can be dropped in from the system, and a file or
 * stream can be dragged onto the timeline to add a track for it.
 */
class FilesPanel : public QWidget
{
    Q_OBJECT

public:
    explicit FilesPanel(QWidget *parent = nullptr);

    void setProject(const Project &project);
    /** Selects a file's row without emitting assetSelected. */
    void selectAsset(const QString &assetId);

signals:
    void importRequested(); // the Import button
    void filesDropped(const QStringList &paths);
    void assetSelected(const QString &assetId, const QString &trackKey);
    void addToTimelineRequested(const QString &assetId, const QString &trackKey);
    void removeRequested(const QString &assetId);

private:
    void showContextMenu(const QPoint &pos);

    FilesTree *m_tree = nullptr;
    QLabel *m_count = nullptr;
    bool m_quiet = false;
};

/** The tree inside the panel: drag in from the system, drag out to the timeline. */
class FilesTree : public QTreeWidget
{
    Q_OBJECT

public:
    explicit FilesTree(QWidget *parent = nullptr);

signals:
    void filesDropped(const QStringList &paths);

protected:
    QMimeData *mimeData(const QList<QTreeWidgetItem *> &items) const override;
    QStringList mimeTypes() const override;
    void dragEnterEvent(QDragEnterEvent *event) override;
    void dragMoveEvent(QDragMoveEvent *event) override;
    void dropEvent(QDropEvent *event) override;
    void paintEvent(QPaintEvent *event) override;
};

} // namespace vl
