#include "TimelineView.h"

#include "model/ProjectEdit.h"
#include "ui/Format.h"
#include "ui/Theme.h"

#include <QHelpEvent>
#include <QMimeData>
#include <QMouseEvent>
#include <QPainter>
#include <QPainterPath>
#include <QScrollBar>
#include <QToolTip>
#include <QWheelEvent>

#include <algorithm>
#include <cmath>

namespace vl {

namespace {

constexpr int kHeaderW = 230;
constexpr int kRulerH = 30;
constexpr int kSectionH = 26;
constexpr int kRowH = 44;
constexpr int kEmptyH = 34;
constexpr int kTailPx = 160; // room after the last clip
constexpr double kMinPps = 2;
constexpr double kMaxPps = 1200;

QString shortName(const Layer &l)
{
    // "Audio: English" -> "English": the section already says what kind it is
    const int colon = l.name.indexOf(QStringLiteral(": "));
    return colon > 0 && colon < 10 ? l.name.mid(colon + 2) : l.name;
}

bool inSection(LayerType section, LayerType type)
{
    if (section == LayerType::Video)
        return type == LayerType::Video || type == LayerType::Visualizer;
    return section == type;
}

} // namespace

TimelineView::TimelineView(QWidget *parent) : QAbstractScrollArea(parent)
{
    setAcceptDrops(true);
    viewport()->setAcceptDrops(true);
    viewport()->setMouseTracking(true);
    setFrameShape(QFrame::NoFrame);
    setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOn);
    setFocusPolicy(Qt::StrongFocus);
    horizontalScrollBar()->setSingleStep(20);
    verticalScrollBar()->setSingleStep(kRowH / 2);
}

void TimelineView::setProject(const Project *project)
{
    m_project = project;
    m_userZoomed = false;
    m_selected.clear();
    refresh();
    zoomToFit();
}

void TimelineView::refresh()
{
    rebuildRows();
    if (!m_userZoomed)
        zoomToFit();
    updateScrollBars();
    viewport()->update();
}

void TimelineView::setSelectedLayer(const QString &layerId)
{
    if (m_selected == layerId)
        return;
    m_selected = layerId;
    viewport()->update();
}

/* Layout --------------------------------------------------------------- */

void TimelineView::rebuildRows()
{
    m_rows.clear();
    int y = 0;
    const QList<QPair<QString, LayerType>> sections{
        {tr("Video"), LayerType::Video},
        {tr("Audio"), LayerType::Audio},
        {tr("Subtitles"), LayerType::Caption},
    };
    for (const auto &[title, type] : sections) {
        m_rows.append({Row::Section, title, -1, type, y, kSectionH});
        y += kSectionH;
        int count = 0;
        if (m_project) {
            for (int i = 0; i < m_project->layers.size(); ++i) {
                if (!inSection(type, m_project->layers[i].type))
                    continue;
                m_rows.append({Row::Track, {}, i, type, y, kRowH});
                y += kRowH;
                ++count;
            }
        }
        if (count == 0) {
            m_rows.append({Row::Empty, {}, -1, type, y, kEmptyH});
            y += kEmptyH;
        }
    }
    m_contentHeight = y;
}

double TimelineView::contentSeconds() const
{
    double end = m_project ? m_project->settings.duration : 10;
    if (m_project)
        for (const Layer &l : m_project->layers)
            for (const Span &s : spansFor(l))
                end = std::max(end, l.offset + s.end);
    return end;
}

QList<TimelineView::Span> TimelineView::spansFor(const Layer &layer) const
{
    if (layer.segments) {
        QList<Span> spans;
        for (const Segment &s : *layer.segments)
            spans.append({s.start, s.end});
        return spans;
    }
    if (layer.type == LayerType::Visualizer)
        return {{layer.startTime, layer.endTime}};

    // The whole track: the file's length, or the track's own span (subtitle files)
    const QString assetId = layer.type == LayerType::Caption && !layer.hasEmbeddedSource()
                                ? layer.subtitleAssetId
                                : (layer.hasEmbeddedSource() ? layer.embeddedAssetId : layer.assetId);
    const Asset *asset = m_project ? m_project->findAsset(assetId) : nullptr;
    const double length = asset && asset->duration ? *asset->duration
                                                   : std::max(0.0, layer.endTime - layer.startTime);
    return {{0, length}};
}

void TimelineView::updateScrollBars()
{
    const int timeW = std::max(0, viewport()->width() - kHeaderW);
    const int contentW = int(std::ceil(contentSeconds() * m_pps)) + kTailPx;
    horizontalScrollBar()->setPageStep(timeW);
    horizontalScrollBar()->setRange(0, std::max(0, contentW - timeW));

    const int trackH = std::max(0, viewport()->height() - kRulerH);
    verticalScrollBar()->setPageStep(trackH);
    verticalScrollBar()->setRange(0, std::max(0, m_contentHeight - trackH));
}

int TimelineView::timeToX(double t) const
{
    return kHeaderW + int(std::lround(t * m_pps)) - horizontalScrollBar()->value();
}

double TimelineView::xToTime(int x) const
{
    return (x - kHeaderW + horizontalScrollBar()->value()) / m_pps;
}

const TimelineView::Row *TimelineView::rowAt(int viewportY) const
{
    if (viewportY < kRulerH)
        return nullptr;
    const int y = viewportY - kRulerH + verticalScrollBar()->value();
    for (const Row &r : m_rows)
        if (y >= r.y && y < r.y + r.h)
            return &r;
    return nullptr;
}

/* Zoom ----------------------------------------------------------------- */

void TimelineView::setZoom(double pps, double anchorTime, int anchorX)
{
    m_pps = std::clamp(pps, kMinPps, kMaxPps);
    updateScrollBars();
    horizontalScrollBar()->setValue(int(std::lround(anchorTime * m_pps)) - (anchorX - kHeaderW));
    viewport()->update();
}

void TimelineView::zoomIn()
{
    m_userZoomed = true;
    setZoom(m_pps * 1.5, xToTime(kHeaderW), kHeaderW);
}

void TimelineView::zoomOut()
{
    m_userZoomed = true;
    setZoom(m_pps / 1.5, xToTime(kHeaderW), kHeaderW);
}

void TimelineView::zoomToFit()
{
    const int timeW = viewport()->width() - kHeaderW - kTailPx / 2;
    if (timeW <= 0)
        return;
    m_userZoomed = false;
    setZoom(timeW / std::max(1.0, contentSeconds()), 0, kHeaderW);
}

/* Painting ------------------------------------------------------------- */

void TimelineView::paintEvent(QPaintEvent *)
{
    QPainter p(viewport());
    p.fillRect(viewport()->rect(), theme::panel());
    paintTracks(p);
    paintHeaders(p);
    paintRuler(p);

    // Corner above the headers: the project length
    const QRect corner(0, 0, kHeaderW, kRulerH);
    p.fillRect(corner, theme::panelAlt());
    p.setPen(theme::textDim());
    p.drawText(corner.adjusted(10, 0, -10, 0), Qt::AlignVCenter | Qt::AlignLeft,
               tr("Length %1").arg(fmt::time(m_project ? m_project->settings.duration : 0, false)));
    p.setPen(theme::border());
    p.drawLine(0, kRulerH - 1, viewport()->width(), kRulerH - 1);
    p.drawLine(kHeaderW - 1, 0, kHeaderW - 1, viewport()->height());

    // Playhead at the start (playback comes in D3)
    const int px = timeToX(0);
    if (px >= kHeaderW) {
        p.setPen(QPen(theme::accent(), 1.5));
        p.drawLine(px, 6, px, viewport()->height());
        QPainterPath head;
        head.moveTo(px - 6, 4);
        head.lineTo(px + 6, 4);
        head.lineTo(px + 6, 12);
        head.lineTo(px, 18);
        head.lineTo(px - 6, 12);
        head.closeSubpath();
        p.setRenderHint(QPainter::Antialiasing);
        p.fillPath(head, theme::accent());
        p.setRenderHint(QPainter::Antialiasing, false);
    }

    if (m_dragOver) {
        p.setPen(QPen(theme::accent(), 2, Qt::DashLine));
        p.drawRect(viewport()->rect().adjusted(1, 1, -2, -2));
    }
}

void TimelineView::paintRuler(QPainter &p)
{
    const QRect ruler(kHeaderW, 0, viewport()->width() - kHeaderW, kRulerH);
    p.fillRect(ruler, theme::panelAlt());
    p.save();
    p.setClipRect(ruler);

    // Major tick step: the first that leaves at least ~90 px between labels
    static const double steps[] = {0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600};
    double step = steps[std::size(steps) - 1];
    for (double s : steps)
        if (s * m_pps >= 90) {
            step = s;
            break;
        }
    const double minor = step / 5;
    const double t0 = std::max(0.0, std::floor(xToTime(kHeaderW) / minor) * minor);
    const double t1 = xToTime(viewport()->width());

    QFont small = p.font();
    small.setPointSizeF(small.pointSizeF() * 0.85);
    p.setFont(small);
    for (int i = 0;; ++i) {
        const double t = t0 + i * minor;
        if (t > t1)
            break;
        const int x = timeToX(t);
        const bool major = std::fmod(std::abs(t) + 1e-6, step) < 1e-3;
        p.setPen(major ? theme::textDim() : theme::border());
        p.drawLine(x, major ? kRulerH - 12 : kRulerH - 6, x, kRulerH - 1);
        if (major) {
            p.setPen(theme::textDim());
            const QString label = step < 1 ? fmt::time(t).left(fmt::time(t).size() - 2)
                                           : fmt::time(t, false);
            p.drawText(x + 4, 4, 100, kRulerH - 14, Qt::AlignLeft | Qt::AlignVCenter, label);
        }
    }
    p.restore();
}

void TimelineView::paintHeaders(QPainter &p)
{
    const QRect area(0, kRulerH, kHeaderW, viewport()->height() - kRulerH);
    p.save();
    p.setClipRect(area);
    p.fillRect(area, theme::panel());
    const int scrollY = verticalScrollBar()->value();
    QFont bold = p.font();
    bold.setBold(true);
    const QFont normal = p.font();
    QFont small = normal;
    small.setPointSizeF(normal.pointSizeF() * 0.85);

    for (const Row &row : m_rows) {
        const QRect r(0, kRulerH + row.y - scrollY, kHeaderW - 1, row.h);
        if (!r.intersects(area))
            continue;

        if (row.kind == Row::Section) {
            p.fillRect(r, theme::panelAlt());
            p.fillRect(QRect(r.left(), r.top(), 3, r.height()), theme::colorFor(row.sectionType));
            p.setFont(bold);
            p.setPen(theme::text());
            p.drawText(r.adjusted(12, 0, -8, 0), Qt::AlignVCenter, row.title.toUpper());
            p.setFont(normal);
            continue;
        }
        if (row.kind == Row::Empty)
            continue;

        const Layer &layer = m_project->layers[row.layer];
        const bool selected = layer.id == m_selected;
        p.fillRect(r, selected ? QColor(0x2b, 0x4a, 0x80, 120) : theme::panel());
        p.setPen(theme::border());
        p.drawLine(r.left(), r.bottom(), r.right(), r.bottom());

        // Enabled dot: filled = playing in the preview
        const QColor c = theme::colorFor(layer.type);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(QPen(layer.visible ? c : theme::textDim(), 1.5));
        p.setBrush(layer.visible ? c : Qt::NoBrush);
        p.drawEllipse(QPointF(16, r.center().y() + 0.5), 4.5, 4.5);
        p.setBrush(Qt::NoBrush);
        p.setRenderHint(QPainter::Antialiasing, false);

        const QRect text = r.adjusted(30, 5, -10, -5);
        p.setFont(normal);
        p.setPen(layer.visible ? theme::text() : theme::textDim());
        p.drawText(text.adjusted(0, 0, 0, -text.height() / 2), Qt::AlignLeft | Qt::AlignVCenter,
                   p.fontMetrics().elidedText(shortName(layer), Qt::ElideMiddle, text.width()));
        p.setFont(small);
        p.setPen(theme::textDim());
        p.drawText(text.adjusted(0, text.height() / 2, 0, 0), Qt::AlignLeft | Qt::AlignVCenter,
                   p.fontMetrics().elidedText(trackDetails(layer), Qt::ElideRight, text.width()));
    }
    p.setFont(normal);
    p.restore();
}

void TimelineView::paintTracks(QPainter &p)
{
    const QRect area(kHeaderW, kRulerH, viewport()->width() - kHeaderW,
                     viewport()->height() - kRulerH);
    p.save();
    p.setClipRect(area);
    const int scrollY = verticalScrollBar()->value();
    const int endX = timeToX(m_project ? m_project->settings.duration : 0);

    for (const Row &row : m_rows) {
        const QRect r(area.left(), kRulerH + row.y - scrollY, area.width(), row.h);
        if (!r.intersects(area))
            continue;

        if (row.kind == Row::Section) {
            p.fillRect(r, theme::panelAlt());
            continue;
        }
        if (row.kind == Row::Empty) {
            p.setPen(theme::textDim());
            p.drawText(r.adjusted(14, 0, 0, 0), Qt::AlignVCenter | Qt::AlignLeft,
                       tr("Drop %1 files here")
                           .arg(row.sectionType == LayerType::Video   ? tr("video")
                                : row.sectionType == LayerType::Audio ? tr("audio")
                                                                      : tr("subtitle")));
            continue;
        }

        const Layer &layer = m_project->layers[row.layer];
        const bool selected = layer.id == m_selected;
        if (selected)
            p.fillRect(r, QColor(0x2b, 0x4a, 0x80, 60));
        // Past the end of the project
        if (endX < r.right())
            p.fillRect(QRect(QPoint(std::max(endX, r.left()), r.top()), r.bottomRight()),
                       QColor(0, 0, 0, 50));
        p.setPen(theme::border());
        p.drawLine(r.left(), r.bottom(), r.right(), r.bottom());

        const QColor base = theme::colorFor(layer.type);
        const QColor fill = layer.visible ? base : QColor::fromHsv(base.hsvHue(), 40, 90);
        for (const Span &s : spansFor(layer)) {
            const int x0 = timeToX(layer.offset + s.start);
            const int x1 = std::max(x0 + 3, timeToX(layer.offset + s.end));
            const QRectF clip(x0 + 0.5, r.top() + 5.5, x1 - x0 - 1, r.height() - 11);
            if (clip.right() < area.left() || clip.left() > area.right())
                continue;

            p.setRenderHint(QPainter::Antialiasing);
            p.setPen(QPen(selected ? Qt::white : fill.darker(150), selected ? 1.6 : 1));
            p.setBrush(fill.darker(layer.visible ? 115 : 100));
            p.drawRoundedRect(clip, 5, 5);
            // A lighter band along the top, like a clip's title strip
            QPainterPath band;
            band.addRoundedRect(clip.adjusted(1, 1, -1, -clip.height() / 2), 4, 4);
            p.fillPath(band, QColor(255, 255, 255, layer.visible ? 22 : 10));
            p.setRenderHint(QPainter::Antialiasing, false);

            const QRect label = clip.toRect().adjusted(8, 2, -6, -2);
            if (label.width() > 24) {
                p.setPen(layer.visible ? Qt::white : QColor(255, 255, 255, 150));
                const QString title = shortName(layer);
                p.drawText(label, Qt::AlignLeft | Qt::AlignVCenter,
                           p.fontMetrics().elidedText(title, Qt::ElideRight, label.width()));
            }
        }
    }

    if (m_project && m_project->layers.isEmpty()) {
        p.setPen(theme::textDim());
        p.drawText(area.adjusted(0, 0, 0, -20), Qt::AlignCenter,
                   tr("Drag files here from the Files panel or from Explorer"));
    }
    p.restore();
}

QString TimelineView::trackDetails(const Layer &layer) const
{
    QStringList parts;
    if (!layer.language.isEmpty())
        parts << layer.language;
    const Asset *asset = m_project->findAsset(
        layer.hasEmbeddedSource() ? layer.embeddedAssetId
                                  : (layer.type == LayerType::Caption ? layer.subtitleAssetId
                                                                      : layer.assetId));
    if (asset) {
        if (const EmbeddedTrack *t = asset->findTrack(layer.embeddedTrackKey))
            parts << t->codec;
        else if (asset->type == AssetType::Subtitle)
            parts << asset->subtitleFormat.toUpper();
        else if (asset->width && asset->height)
            parts << QStringLiteral("%1×%2").arg(*asset->width).arg(*asset->height);
    }
    if (std::abs(layer.offset) >= 0.0005)
        parts << fmt::offset(layer.offset);
    if (!layer.includeInExport)
        parts << tr("not exported");
    return parts.join(QStringLiteral(" · "));
}

/* Interaction ---------------------------------------------------------- */

void TimelineView::resizeEvent(QResizeEvent *event)
{
    QAbstractScrollArea::resizeEvent(event);
    if (!m_userZoomed)
        zoomToFit();
    updateScrollBars();
}

void TimelineView::mousePressEvent(QMouseEvent *event)
{
    const Row *row = rowAt(int(event->position().y()));
    const QString id = row && row->kind == Row::Track ? m_project->layers[row->layer].id : QString();
    if (id != m_selected) {
        m_selected = id;
        viewport()->update();
        emit layerSelected(id);
    }
}

void TimelineView::wheelEvent(QWheelEvent *event)
{
    const int delta = event->angleDelta().y();
    if (event->modifiers() & Qt::ControlModifier) {
        const int x = std::max(kHeaderW, int(event->position().x()));
        m_userZoomed = true;
        setZoom(m_pps * std::pow(1.0015, delta), xToTime(x), x);
        event->accept();
    } else if (event->modifiers() & Qt::ShiftModifier) {
        horizontalScrollBar()->setValue(horizontalScrollBar()->value() - delta);
        event->accept();
    } else {
        QAbstractScrollArea::wheelEvent(event);
    }
}

bool TimelineView::viewportEvent(QEvent *event)
{
    if (event->type() == QEvent::ToolTip && m_project) {
        auto *help = static_cast<QHelpEvent *>(event);
        const Row *row = rowAt(help->pos().y());
        if (row && row->kind == Row::Track) {
            const Layer &l = m_project->layers[row->layer];
            QString tip = QStringLiteral("<b>%1</b>").arg(l.name.toHtmlEscaped());
            const QString details = trackDetails(l);
            if (!details.isEmpty())
                tip += QStringLiteral("<br>") + details.toHtmlEscaped();
            for (const Span &s : spansFor(l))
                tip += QStringLiteral("<br>%1 – %2").arg(fmt::time(l.offset + s.start),
                                                         fmt::time(l.offset + s.end));
            tip += QStringLiteral("<br>") + (l.visible ? tr("On") : tr("Off"));
            QToolTip::showText(help->globalPos(), tip, viewport());
        } else {
            QToolTip::hideText();
        }
        return true;
    }
    return QAbstractScrollArea::viewportEvent(event);
}

void TimelineView::dragEnterEvent(QDragEnterEvent *event)
{
    const QMimeData *mime = event->mimeData();
    if (mime->hasFormat(theme::kAssetMime) || mime->hasUrls()) {
        event->acceptProposedAction();
        m_dragOver = true;
        viewport()->update();
    }
}

void TimelineView::dragMoveEvent(QDragMoveEvent *event)
{
    event->acceptProposedAction();
}

void TimelineView::dragLeaveEvent(QDragLeaveEvent *)
{
    m_dragOver = false;
    viewport()->update();
}

void TimelineView::dropEvent(QDropEvent *event)
{
    m_dragOver = false;
    viewport()->update();
    const QMimeData *mime = event->mimeData();
    if (mime->hasFormat(theme::kAssetMime)) {
        const QStringList parts = QString::fromUtf8(mime->data(theme::kAssetMime)).split(QLatin1Char('\n'));
        event->acceptProposedAction();
        emit assetDropped(parts.value(0), parts.value(1));
        return;
    }
    QStringList paths;
    for (const QUrl &url : mime->urls())
        if (url.isLocalFile())
            paths << url.toLocalFile();
    event->acceptProposedAction();
    if (!paths.isEmpty())
        emit filesDropped(paths);
}

} // namespace vl
