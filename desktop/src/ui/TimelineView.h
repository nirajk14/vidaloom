#pragma once

#include "model/Project.h"

#include <QAbstractScrollArea>
#include <QList>

namespace vl {

/**
 * The timeline: a time ruler, then the web app's sections (Video, Audio, Subtitles)
 * with one row per track, in row order. Each track's kept parts are drawn as clips at
 * composition time (offset + track time). Track headers stay on the left while the time
 * area scrolls; Ctrl+wheel zooms around the pointer.
 *
 * For now tracks are selected, not edited: moving clips and offsets come in D4.
 */
class TimelineView : public QAbstractScrollArea
{
    Q_OBJECT

public:
    explicit TimelineView(QWidget *parent = nullptr);

    /** The project is read on every refresh(); it must outlive the view. */
    void setProject(const Project *project);
    void refresh();

    QString selectedLayer() const { return m_selected; }
    void setSelectedLayer(const QString &layerId);

    void zoomIn();
    void zoomOut();
    void zoomToFit();

signals:
    void layerSelected(const QString &layerId);
    /** A file or stream dragged from the Files panel (trackKey empty = the file itself). */
    void assetDropped(const QString &assetId, const QString &trackKey);
    void filesDropped(const QStringList &paths);

protected:
    void paintEvent(QPaintEvent *event) override;
    void resizeEvent(QResizeEvent *event) override;
    void mousePressEvent(QMouseEvent *event) override;
    void wheelEvent(QWheelEvent *event) override;
    bool viewportEvent(QEvent *event) override;
    void dragEnterEvent(QDragEnterEvent *event) override;
    void dragMoveEvent(QDragMoveEvent *event) override;
    void dragLeaveEvent(QDragLeaveEvent *event) override;
    void dropEvent(QDropEvent *event) override;

private:
    struct Row
    {
        enum Kind { Section, Track, Empty } kind;
        QString title;
        int layer = -1; // index into project->layers
        LayerType sectionType = LayerType::Video;
        int y = 0;
        int h = 0;
    };
    struct Span
    {
        double start;
        double end;
    };

    void rebuildRows();
    void updateScrollBars();
    void setZoom(double pixelsPerSecond, double anchorTime, int anchorX);
    double contentSeconds() const;
    QList<Span> spansFor(const Layer &layer) const;
    const Row *rowAt(int viewportY) const;
    int timeToX(double t) const;
    double xToTime(int x) const;
    QString trackDetails(const Layer &layer) const;

    void paintRuler(QPainter &p);
    void paintHeaders(QPainter &p);
    void paintTracks(QPainter &p);

    const Project *m_project = nullptr;
    QList<Row> m_rows;
    int m_contentHeight = 0;
    double m_pps = 40; // pixels per second
    bool m_userZoomed = false;
    QString m_selected;
    bool m_dragOver = false;
};

} // namespace vl
