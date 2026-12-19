#include "FilesPanel.h"

#include "model/ProjectEdit.h"
#include "ui/Format.h"
#include "ui/Theme.h"

#include <QClipboard>
#include <QDesktopServices>
#include <QDir>
#include <QDragEnterEvent>
#include <QFileInfo>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QHeaderView>
#include <QLabel>
#include <QMenu>
#include <QMimeData>
#include <QPainter>
#include <QProcess>
#include <QPushButton>
#include <QUrl>
#include <QVBoxLayout>

namespace vl {

namespace {

enum Column { Name, Info, Length, Size, ColumnCount };
enum Role { AssetIdRole = Qt::UserRole, TrackKeyRole, PathRole };

QString typeLabel(AssetType t)
{
    switch (t) {
    case AssetType::Video: return QObject::tr("Video");
    case AssetType::Audio: return QObject::tr("Audio");
    case AssetType::Subtitle: return QObject::tr("Subtitles");
    }
    return {};
}

bool isMissing(const Asset &a)
{
    return a.path.isEmpty() || !QFileInfo::exists(a.path);
}

void revealInExplorer(const QString &path)
{
#ifdef Q_OS_WIN
    QProcess::startDetached(QStringLiteral("explorer.exe"),
                            {QStringLiteral("/select,"), QDir::toNativeSeparators(path)});
#else
    QDesktopServices::openUrl(QUrl::fromLocalFile(QFileInfo(path).absolutePath()));
#endif
}

} // namespace

/* FilesTree ------------------------------------------------------------- */

FilesTree::FilesTree(QWidget *parent) : QTreeWidget(parent)
{
    setColumnCount(ColumnCount);
    setHeaderLabels({tr("Name"), tr("Details"), tr("Length"), tr("Size")});
    setDragEnabled(true);
    setAcceptDrops(true);
    setDropIndicatorShown(false);
    setDragDropMode(QAbstractItemView::DragDrop);
    setDefaultDropAction(Qt::CopyAction);
    setSelectionMode(QAbstractItemView::SingleSelection);
    setUniformRowHeights(true);
    setIconSize(QSize(16, 16));
    setIndentation(16);
    setContextMenuPolicy(Qt::CustomContextMenu);
    header()->setStretchLastSection(false);
    header()->setSectionResizeMode(Name, QHeaderView::Stretch);
    for (int c = Info; c < ColumnCount; ++c)
        header()->setSectionResizeMode(c, QHeaderView::ResizeToContents);
}

QStringList FilesTree::mimeTypes() const
{
    return {QString::fromLatin1(theme::kAssetMime), QStringLiteral("text/uri-list")};
}

QMimeData *FilesTree::mimeData(const QList<QTreeWidgetItem *> &items) const
{
    if (items.isEmpty())
        return nullptr;
    const QTreeWidgetItem *item = items.first();
    const QString assetId = item->data(Name, AssetIdRole).toString();
    if (assetId.isEmpty())
        return nullptr;
    auto *mime = new QMimeData;
    const QString payload = assetId + QLatin1Char('\n') + item->data(Name, TrackKeyRole).toString();
    mime->setData(theme::kAssetMime, payload.toUtf8());
    return mime;
}

void FilesTree::dragEnterEvent(QDragEnterEvent *event)
{
    if (event->mimeData()->hasUrls() && event->source() != this)
        event->acceptProposedAction();
    else
        QTreeWidget::dragEnterEvent(event);
}

void FilesTree::dragMoveEvent(QDragMoveEvent *event)
{
    if (event->mimeData()->hasUrls() && event->source() != this)
        event->acceptProposedAction();
    else
        event->ignore(); // no reordering inside the tree
}

void FilesTree::dropEvent(QDropEvent *event)
{
    QStringList paths;
    for (const QUrl &url : event->mimeData()->urls())
        if (url.isLocalFile())
            paths << url.toLocalFile();
    event->acceptProposedAction();
    if (!paths.isEmpty())
        emit filesDropped(paths);
}

void FilesTree::paintEvent(QPaintEvent *event)
{
    QTreeWidget::paintEvent(event);
    if (topLevelItemCount() > 0)
        return;
    QPainter p(viewport());
    const QRect r = viewport()->rect().adjusted(14, 14, -14, -14);
    QPen pen(theme::border(), 1.5, Qt::DashLine);
    p.setRenderHint(QPainter::Antialiasing);
    p.setPen(pen);
    p.drawRoundedRect(r, 8, 8);
    p.setPen(theme::textDim());
    p.drawText(r, Qt::AlignCenter | Qt::TextWordWrap,
               tr("Drop video, audio or subtitle files here\nor use Import (Ctrl+I)"));
}

/* FilesPanel ----------------------------------------------------------- */

FilesPanel::FilesPanel(QWidget *parent) : QWidget(parent)
{
    auto *layout = new QVBoxLayout(this);
    layout->setContentsMargins(0, 0, 0, 0);
    layout->setSpacing(0);

    auto *bar = new QWidget(this);
    auto *barLayout = new QHBoxLayout(bar);
    barLayout->setContentsMargins(8, 6, 8, 6);
    auto *importButton = new QPushButton(tr("Import…"), bar);
    importButton->setToolTip(tr("Import files (Ctrl+I)"));
    m_count = new QLabel(bar);
    m_count->setObjectName(QStringLiteral("emptyHint"));
    barLayout->addWidget(importButton);
    barLayout->addStretch();
    barLayout->addWidget(m_count);
    layout->addWidget(bar);

    m_tree = new FilesTree(this);
    layout->addWidget(m_tree, 1);

    connect(importButton, &QPushButton::clicked, this, &FilesPanel::importRequested);
    connect(m_tree, &FilesTree::filesDropped, this, &FilesPanel::filesDropped);
    connect(m_tree, &QTreeWidget::customContextMenuRequested, this, &FilesPanel::showContextMenu);
    connect(m_tree, &QTreeWidget::currentItemChanged, this, [this](QTreeWidgetItem *item) {
        if (!m_quiet && item)
            emit assetSelected(item->data(Name, AssetIdRole).toString(),
                               item->data(Name, TrackKeyRole).toString());
    });
    connect(m_tree, &QTreeWidget::itemDoubleClicked, this, [this](QTreeWidgetItem *item) {
        emit addToTimelineRequested(item->data(Name, AssetIdRole).toString(),
                                    item->data(Name, TrackKeyRole).toString());
    });
}

void FilesPanel::setProject(const Project &project)
{
    // Keep which files were expanded and which row was current
    QSet<QString> collapsed;
    for (int i = 0; i < m_tree->topLevelItemCount(); ++i)
        if (!m_tree->topLevelItem(i)->isExpanded())
            collapsed << m_tree->topLevelItem(i)->data(Name, AssetIdRole).toString();
    QString currentAsset, currentKey;
    if (auto *cur = m_tree->currentItem()) {
        currentAsset = cur->data(Name, AssetIdRole).toString();
        currentKey = cur->data(Name, TrackKeyRole).toString();
    }

    m_quiet = true;
    m_tree->clear();
    QTreeWidgetItem *restore = nullptr;

    for (const Asset &asset : project.assets) {
        auto *item = new QTreeWidgetItem(m_tree);
        item->setIcon(Name, theme::iconFor(asset.type));
        item->setText(Name, asset.name);
        item->setData(Name, AssetIdRole, asset.id);
        item->setData(Name, PathRole, asset.path);
        item->setFlags(item->flags() | Qt::ItemIsDragEnabled);

        QString info = typeLabel(asset.type);
        if (asset.width && asset.height)
            info = QStringLiteral("%1×%2").arg(*asset.width).arg(*asset.height);
        else if (asset.type == AssetType::Subtitle && !asset.subtitleFormat.isEmpty())
            info = asset.subtitleFormat.toUpper();
        item->setText(Info, info);
        if (asset.duration)
            item->setText(Length, fmt::time(*asset.duration, false));
        if (asset.size > 0)
            item->setText(Size, fmt::size(asset.size));
        for (int c = Length; c <= Size; ++c)
            item->setTextAlignment(c, Qt::AlignRight | Qt::AlignVCenter);

        if (isMissing(asset)) {
            item->setForeground(Name, theme::danger());
            item->setToolTip(Name, tr("File not found: %1").arg(asset.path.isEmpty() ? asset.name : asset.path));
        } else {
            item->setToolTip(Name, asset.path);
        }

        for (const EmbeddedTrack &t : asset.embeddedTracks) {
            auto *child = new QTreeWidgetItem(item);
            child->setIcon(Name, theme::iconFor(t.kind));
            const QString kind = t.kind == TrackKind::Video   ? tr("Video")
                                 : t.kind == TrackKind::Audio ? tr("Audio")
                                                              : tr("Subtitles");
            QString title = kind;
            if (t.kind != TrackKind::Video)
                title += QStringLiteral(" · ") + embeddedTrackTitle(t);
            if (t.isDefault)
                title += tr(" (default)");
            child->setText(Name, title);
            child->setText(Info, t.codec);
            child->setData(Name, AssetIdRole, asset.id);
            child->setData(Name, TrackKeyRole, t.kind == TrackKind::Video ? QString() : t.key);
            child->setForeground(Info, theme::textDim());
            if (asset.id == currentAsset && child->data(Name, TrackKeyRole).toString() == currentKey
                && !currentKey.isEmpty())
                restore = child;
        }
        item->setExpanded(!collapsed.contains(asset.id));
        if (asset.id == currentAsset && currentKey.isEmpty())
            restore = item;
    }
    if (restore)
        m_tree->setCurrentItem(restore);
    m_quiet = false;

    const int n = project.assets.size();
    m_count->setText(n == 0 ? QString() : tr("%n file(s)", nullptr, n));
}

void FilesPanel::selectAsset(const QString &assetId)
{
    m_quiet = true;
    for (int i = 0; i < m_tree->topLevelItemCount(); ++i) {
        QTreeWidgetItem *item = m_tree->topLevelItem(i);
        if (item->data(Name, AssetIdRole).toString() == assetId) {
            m_tree->setCurrentItem(item);
            m_tree->scrollToItem(item);
            break;
        }
    }
    m_quiet = false;
}

void FilesPanel::showContextMenu(const QPoint &pos)
{
    QTreeWidgetItem *item = m_tree->itemAt(pos);
    QMenu menu(this);
    if (!item) {
        menu.addAction(tr("Import Files…"), this, &FilesPanel::importRequested);
        menu.exec(m_tree->viewport()->mapToGlobal(pos));
        return;
    }
    QTreeWidgetItem *top = item->parent() ? item->parent() : item;
    const QString assetId = item->data(Name, AssetIdRole).toString();
    const QString trackKey = item->data(Name, TrackKeyRole).toString();
    const QString path = top->data(Name, PathRole).toString();
    const bool exists = !path.isEmpty() && QFileInfo::exists(path);

    menu.addAction(tr("Add to Timeline"), this, [=, this] {
        emit addToTimelineRequested(assetId, trackKey);
    });
    menu.addSeparator();
    menu.addAction(tr("Reveal in Explorer"), this, [path] { revealInExplorer(path); })
        ->setEnabled(exists);
    menu.addAction(tr("Copy Path"), this, [path] { QGuiApplication::clipboard()->setText(path); })
        ->setEnabled(!path.isEmpty());
    menu.addSeparator();
    menu.addAction(tr("Remove from Project"), this, [=, this] { emit removeRequested(assetId); });
    menu.exec(m_tree->viewport()->mapToGlobal(pos));
}

} // namespace vl
