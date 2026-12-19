#include "TrackList.h"

#include "model/ProjectEdit.h"

#include <QFileInfo>
#include <QHeaderView>

#include <cmath>

namespace vl {

namespace {

enum Column { Name, Enabled, Export, Language, Codec, Length, Offset, File, ColumnCount };

QString formatTime(double seconds)
{
    const qint64 ms = std::llround(seconds * 1000);
    const qint64 h = ms / 3600000, m = ms / 60000 % 60, s = ms / 1000 % 60, rest = ms % 1000;
    const QString mss = QStringLiteral("%1:%2.%3")
                            .arg(m, 2, 10, QLatin1Char('0'))
                            .arg(s, 2, 10, QLatin1Char('0'))
                            .arg(rest, 3, 10, QLatin1Char('0'));
    return h > 0 ? QStringLiteral("%1:%2").arg(h).arg(mss) : mss;
}

QString formatOffset(double seconds)
{
    if (std::abs(seconds) < 0.0005)
        return QStringLiteral("0");
    return QStringLiteral("%1%2 s").arg(seconds > 0 ? "+" : "").arg(seconds, 0, 'f', 3);
}

} // namespace

TrackList::TrackList(QWidget *parent) : QTreeWidget(parent)
{
    setColumnCount(ColumnCount);
    setHeaderLabels({tr("Track"), tr("On"), tr("Export"), tr("Language"), tr("Codec"),
                     tr("Length"), tr("Offset"), tr("File")});
    setRootIsDecorated(false);
    setUniformRowHeights(true);
    setAlternatingRowColors(true);
    setSelectionMode(QAbstractItemView::SingleSelection);
    header()->setStretchLastSection(true);
    header()->setSectionResizeMode(Name, QHeaderView::Interactive);
    setColumnWidth(Name, 320);
}

void TrackList::setProject(const Project &project)
{
    clear();

    struct Section
    {
        QString title;
        QList<LayerType> types;
    };
    const QList<Section> sections{
        {tr("Video"), {LayerType::Video, LayerType::Visualizer}},
        {tr("Audio"), {LayerType::Audio}},
        {tr("Subtitles"), {LayerType::Caption}},
    };

    QFont sectionFont = font();
    sectionFont.setBold(true);

    for (const Section &section : sections) {
        auto *head = new QTreeWidgetItem(this, {section.title});
        head->setFirstColumnSpanned(true);
        head->setFont(Name, sectionFont);
        head->setFlags(Qt::ItemIsEnabled);

        int count = 0;
        for (const Layer &layer : project.layers) {
            if (!section.types.contains(layer.type))
                continue;
            ++count;

            const QString assetId =
                layer.type == LayerType::Caption ? layer.subtitleAssetId : layer.assetId;
            const Asset *asset = project.findAsset(
                layer.hasEmbeddedSource() ? layer.embeddedAssetId : assetId);
            const EmbeddedTrack *stream =
                asset && layer.hasEmbeddedSource() ? asset->findTrack(layer.embeddedTrackKey)
                                                   : nullptr;
            // A video's own picture: the first video stream inside it
            if (!stream && asset && layer.type == LayerType::Video)
                for (const EmbeddedTrack &t : asset->embeddedTracks)
                    if (t.kind == TrackKind::Video) {
                        stream = &t;
                        break;
                    }

            auto *item = new QTreeWidgetItem(head);
            item->setData(Name, Qt::UserRole, layer.id);
            item->setText(Name, layer.name);
            item->setText(Enabled, layer.visible ? QStringLiteral("✓") : QString());
            item->setText(Export, layer.includeInExport ? QStringLiteral("✓") : QString());
            item->setText(Language, layer.language);

            QString codec = stream ? stream->codec : QString();
            if (!stream && asset && asset->type == AssetType::Subtitle)
                codec = asset->subtitleFormat.toUpper();
            if (layer.type == LayerType::Video && asset && asset->width && asset->height)
                codec += QStringLiteral(" %1×%2").arg(*asset->width).arg(*asset->height);
            item->setText(Codec, codec.trimmed());

            if (asset && asset->duration)
                item->setText(Length, formatTime(*asset->duration));
            if (layer.type != LayerType::Visualizer)
                item->setText(Offset, formatOffset(layer.offset));

            if (!asset) {
                item->setText(File, tr("(no file)"));
            } else if (asset->path.isEmpty() || !QFileInfo::exists(asset->path)) {
                item->setText(File, tr("Missing: %1").arg(asset->path.isEmpty() ? asset->name
                                                                                 : asset->path));
                item->setForeground(File, QColor(0xd9, 0x48, 0x3b));
            } else {
                item->setText(File, asset->name);
                item->setToolTip(File, asset->path);
            }
            for (int c = Enabled; c <= Export; ++c)
                item->setTextAlignment(c, Qt::AlignCenter);
            if (!layer.visible)
                item->setForeground(Name, palette().color(QPalette::Disabled, QPalette::Text));
        }
        if (count == 0) {
            auto *empty = new QTreeWidgetItem(head, {tr("No tracks")});
            empty->setFlags(Qt::NoItemFlags);
            empty->setFirstColumnSpanned(true);
        }
        head->setExpanded(true);
    }
}

} // namespace vl
