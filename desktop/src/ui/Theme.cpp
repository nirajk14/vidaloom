#include "Theme.h"

#include <QApplication>
#include <QPainter>
#include <QPalette>
#include <QPixmap>
#include <QStyleFactory>

namespace vl::theme {

QColor accent() { return QColor(0x4f, 0x8c, 0xff); }
QColor panel() { return QColor(0x1e, 0x1f, 0x22); }
QColor panelAlt() { return QColor(0x26, 0x28, 0x2c); }
QColor border() { return QColor(0x36, 0x39, 0x3f); }
QColor text() { return QColor(0xdf, 0xe1, 0xe5); }
QColor textDim() { return QColor(0x8b, 0x90, 0x99); }
QColor danger() { return QColor(0xe0, 0x5a, 0x4f); }

namespace {
const QColor kVideo(0x3d, 0x7b, 0xe0);
const QColor kAudio(0x2f, 0xa3, 0x7a);
const QColor kSubtitle(0xd3, 0x9b, 0x2a);
const QColor kVisualizer(0x9b, 0x6b, 0xdf);
} // namespace

QColor colorFor(AssetType type)
{
    switch (type) {
    case AssetType::Video: return kVideo;
    case AssetType::Audio: return kAudio;
    case AssetType::Subtitle: return kSubtitle;
    }
    return kVideo;
}

QColor colorFor(LayerType type)
{
    switch (type) {
    case LayerType::Video: return kVideo;
    case LayerType::Audio: return kAudio;
    case LayerType::Caption: return kSubtitle;
    case LayerType::Visualizer: return kVisualizer;
    }
    return kVideo;
}

QColor colorFor(TrackKind kind)
{
    switch (kind) {
    case TrackKind::Video: return kVideo;
    case TrackKind::Audio: return kAudio;
    case TrackKind::Subtitle: return kSubtitle;
    }
    return kVideo;
}

QIcon badge(const QString &letter, const QColor &color)
{
    QIcon icon;
    for (int size : {16, 32}) {
        QPixmap pm(size, size);
        pm.fill(Qt::transparent);
        QPainter p(&pm);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(Qt::NoPen);
        p.setBrush(color);
        const qreal m = size / 16.0;
        p.drawRoundedRect(QRectF(1 * m, 1 * m, 14 * m, 14 * m), 3 * m, 3 * m);
        QFont f = p.font();
        f.setBold(true);
        f.setPixelSize(int(10 * m));
        p.setFont(f);
        p.setPen(Qt::white);
        p.drawText(pm.rect(), Qt::AlignCenter, letter);
        icon.addPixmap(pm);
    }
    return icon;
}

QIcon iconFor(AssetType type)
{
    switch (type) {
    case AssetType::Video: return badge(QStringLiteral("V"), kVideo);
    case AssetType::Audio: return badge(QStringLiteral("A"), kAudio);
    case AssetType::Subtitle: return badge(QStringLiteral("S"), kSubtitle);
    }
    return {};
}

QIcon iconFor(TrackKind kind)
{
    switch (kind) {
    case TrackKind::Video: return badge(QStringLiteral("V"), kVideo.darker(130));
    case TrackKind::Audio: return badge(QStringLiteral("A"), kAudio.darker(130));
    case TrackKind::Subtitle: return badge(QStringLiteral("S"), kSubtitle.darker(130));
    }
    return {};
}

void apply(QApplication &app)
{
    app.setStyle(QStyleFactory::create(QStringLiteral("Fusion")));

    QPalette pal;
    pal.setColor(QPalette::Window, QColor(0x18, 0x19, 0x1c));
    pal.setColor(QPalette::WindowText, text());
    pal.setColor(QPalette::Base, panel());
    pal.setColor(QPalette::AlternateBase, QColor(0x23, 0x24, 0x28));
    pal.setColor(QPalette::ToolTipBase, panelAlt());
    pal.setColor(QPalette::ToolTipText, text());
    pal.setColor(QPalette::Text, text());
    pal.setColor(QPalette::Button, panelAlt());
    pal.setColor(QPalette::ButtonText, text());
    pal.setColor(QPalette::BrightText, Qt::white);
    pal.setColor(QPalette::Highlight, accent());
    pal.setColor(QPalette::HighlightedText, Qt::white);
    pal.setColor(QPalette::Link, accent());
    pal.setColor(QPalette::PlaceholderText, textDim());
    pal.setColor(QPalette::Mid, border());
    pal.setColor(QPalette::Dark, QColor(0x12, 0x13, 0x15));
    for (auto role : {QPalette::Text, QPalette::WindowText, QPalette::ButtonText})
        pal.setColor(QPalette::Disabled, role, textDim().darker(130));
    app.setPalette(pal);

    app.setStyleSheet(QStringLiteral(R"(
        QMainWindow::separator { background: #18191c; width: 4px; height: 4px; }
        QMainWindow::separator:hover { background: #4f8cff; }
        QDockWidget { color: #dfe1e5; font-weight: 600; }
        QDockWidget::title {
            background: #26282c; padding: 6px 8px; border-bottom: 1px solid #36393f;
        }
        QToolBar { background: #1e1f22; border: none; border-bottom: 1px solid #36393f;
                   spacing: 2px; padding: 3px 6px; }
        QToolButton { color: #dfe1e5; padding: 4px 9px; border-radius: 4px; }
        QToolButton:hover { background: #2e3136; }
        QToolButton:pressed { background: #36393f; }
        QTreeView { border: none; outline: none; }
        QTreeView::item { padding: 3px 0; }
        QTreeView::item:selected { background: #2b4a80; color: white; }
        QHeaderView::section { background: #26282c; color: #8b9099; border: none;
                               border-right: 1px solid #36393f; padding: 4px 6px; }
        QStatusBar { background: #1e1f22; color: #8b9099; border-top: 1px solid #36393f; }
        QMenuBar { background: #1e1f22; }
        QMenuBar::item:selected { background: #2e3136; }
        QMenu { background: #26282c; border: 1px solid #36393f; }
        QMenu::item:selected { background: #2b4a80; }
        QScrollBar:vertical, QScrollBar:horizontal { background: #1e1f22; border: none; }
        QScrollBar:vertical { width: 11px; }
        QScrollBar:horizontal { height: 11px; }
        QScrollBar::handle { background: #3a3d44; border-radius: 4px; margin: 2px; }
        QScrollBar::handle:hover { background: #4a4e57; }
        QScrollBar::add-line, QScrollBar::sub-line { width: 0; height: 0; }
        QScrollBar::add-page, QScrollBar::sub-page { background: none; }
        QPushButton { background: #2e3136; border: 1px solid #3a3d44; border-radius: 4px;
                      padding: 5px 12px; }
        QPushButton:hover { background: #363a40; }
        QLabel#inspectorKey { color: #8b9099; }
        QLabel#emptyHint { color: #8b9099; }
    )"));
}

} // namespace vl::theme
