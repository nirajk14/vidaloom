#include "Inspector.h"

#include "model/ProjectEdit.h"
#include "ui/Format.h"
#include "ui/Theme.h"

#include <QFileInfo>
#include <QFormLayout>
#include <QHBoxLayout>
#include <QLabel>
#include <QVBoxLayout>

namespace vl {

namespace {

QString typeName(LayerType t)
{
    switch (t) {
    case LayerType::Video: return QObject::tr("Video track");
    case LayerType::Audio: return QObject::tr("Audio track");
    case LayerType::Caption: return QObject::tr("Subtitle track");
    case LayerType::Visualizer: return QObject::tr("Visualizer");
    }
    return {};
}

QString typeName(AssetType t)
{
    switch (t) {
    case AssetType::Video: return QObject::tr("Video file");
    case AssetType::Audio: return QObject::tr("Audio file");
    case AssetType::Subtitle: return QObject::tr("Subtitle file");
    }
    return {};
}

QString yesNo(bool b)
{
    return b ? QObject::tr("Yes") : QObject::tr("No");
}

} // namespace

Inspector::Inspector(QWidget *parent) : QScrollArea(parent)
{
    setWidgetResizable(true);
    setFrameShape(QFrame::NoFrame);
    setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
    m_body = new QWidget(this);
    auto *layout = new QVBoxLayout(m_body);
    layout->setContentsMargins(14, 12, 14, 12);
    layout->setSpacing(10);

    auto *head = new QHBoxLayout;
    m_swatch = new QWidget(m_body);
    m_swatch->setFixedSize(6, 34);
    m_title = new QLabel(m_body);
    QFont big = m_title->font();
    big.setPointSizeF(big.pointSizeF() * 1.15);
    big.setBold(true);
    m_title->setFont(big);
    m_title->setWordWrap(true);
    m_subtitle = new QLabel(m_body);
    m_subtitle->setObjectName(QStringLiteral("inspectorKey"));
    auto *titles = new QVBoxLayout;
    titles->setSpacing(2);
    titles->addWidget(m_title);
    titles->addWidget(m_subtitle);
    head->addWidget(m_swatch);
    head->addSpacing(6);
    head->addLayout(titles, 1);
    layout->addLayout(head);

    m_form = new QFormLayout;
    m_form->setHorizontalSpacing(14);
    m_form->setVerticalSpacing(7);
    m_form->setLabelAlignment(Qt::AlignLeft);
    m_form->setFieldGrowthPolicy(QFormLayout::AllNonFixedFieldsGrow);
    layout->addLayout(m_form);
    layout->addStretch();
    setWidget(m_body);
    showNothing();
}

void Inspector::begin(const QString &title, const QString &subtitle, const QColor &color)
{
    while (m_form->rowCount() > 0)
        m_form->removeRow(0);
    m_title->setText(title);
    m_subtitle->setText(subtitle);
    m_subtitle->setVisible(!subtitle.isEmpty());
    m_swatch->setVisible(color.isValid());
    m_swatch->setStyleSheet(QStringLiteral("background:%1;border-radius:3px;").arg(color.name()));
}

void Inspector::addRow(const QString &key, const QString &value, bool dim)
{
    auto *k = new QLabel(key);
    k->setObjectName(QStringLiteral("inspectorKey"));
    // Let long paths wrap after separators (QLabel only breaks at spaces)
    QString shown = value.isEmpty() ? QStringLiteral("—") : value.toHtmlEscaped();
    shown.replace(QLatin1Char('\\'), QStringLiteral("\\&#8203;"));
    shown.replace(QLatin1Char('/'), QStringLiteral("/&#8203;"));
    auto *v = new QLabel(shown);
    v->setTextFormat(Qt::RichText);
    v->setToolTip(value);
    v->setWordWrap(true);
    v->setTextInteractionFlags(Qt::TextSelectableByMouse);
    if (dim || value.isEmpty())
        v->setStyleSheet(QStringLiteral("color:%1;").arg(theme::textDim().name()));
    m_form->addRow(k, v);
}

void Inspector::addHeading(const QString &text)
{
    auto *h = new QLabel(text.toUpper());
    h->setStyleSheet(QStringLiteral("color:%1;font-weight:600;padding-top:8px;")
                         .arg(theme::textDim().name()));
    m_form->addRow(h);
}

void Inspector::showNothing()
{
    begin(tr("Nothing selected"), tr("Select a file or a track to see its details."), QColor());
}

void Inspector::showLayer(const Project &project, const QString &layerId)
{
    const Layer *layer = nullptr;
    for (const Layer &l : project.layers)
        if (l.id == layerId)
            layer = &l;
    if (!layer) {
        showNothing();
        return;
    }
    begin(layer->name, typeName(layer->type), theme::colorFor(layer->type));

    const QString assetId = layer->hasEmbeddedSource() ? layer->embeddedAssetId
                            : layer->type == LayerType::Caption ? layer->subtitleAssetId
                                                                : layer->assetId;
    const Asset *asset = project.findAsset(assetId);
    const EmbeddedTrack *stream = asset ? asset->findTrack(layer->embeddedTrackKey) : nullptr;

    addHeading(tr("Track"));
    addRow(tr("On"), yesNo(layer->visible));
    if (layer->type != LayerType::Video && layer->type != LayerType::Visualizer) {
        addRow(tr("Export"), yesNo(layer->includeInExport));
        addRow(tr("Role"), layer->trackRole == TrackRole::Alternative
                               ? tr("Alternative (one plays at a time)")
                               : tr("Concurrent (plays with others)"));
        addRow(tr("Language"), layer->language);
    }
    addRow(tr("Offset"), fmt::offset(layer->offset));
    if (layer->segments)
        addRow(tr("Parts"), QString::number(layer->segments->size()));

    addHeading(tr("Source"));
    if (asset) {
        addRow(tr("File"), asset->name);
        addRow(tr("Path"), asset->path.isEmpty() ? tr("(no path: saved by the web app)") : asset->path,
               asset->path.isEmpty());
        if (!asset->path.isEmpty() && !QFileInfo::exists(asset->path))
            addRow(tr("Status"), tr("File not found"));
        if (stream) {
            addRow(tr("Stream"), embeddedTrackTitle(*stream));
            addRow(tr("Codec"), stream->codec);
        } else if (asset->type == AssetType::Subtitle) {
            addRow(tr("Format"), asset->subtitleFormat.toUpper());
            if (asset->subtitleCueCount)
                addRow(tr("Cues"), QString::number(*asset->subtitleCueCount));
        }
        if (asset->duration)
            addRow(tr("Length"), fmt::time(*asset->duration));
    } else {
        addRow(tr("File"), tr("(none)"), true);
    }
}

void Inspector::showAsset(const Project &project, const QString &assetId, const QString &trackKey)
{
    const Asset *asset = project.findAsset(assetId);
    if (!asset) {
        showNothing();
        return;
    }
    if (const EmbeddedTrack *t = asset->findTrack(trackKey)) {
        begin(embeddedTrackTitle(*t), tr("Stream in %1").arg(asset->name), theme::colorFor(t->kind));
        addHeading(tr("Stream"));
        addRow(tr("Kind"), toString(t->kind));
        addRow(tr("Codec"), t->codec);
        addRow(tr("Language"), t->language);
        addRow(tr("Name"), t->name);
        addRow(tr("Default"), yesNo(t->isDefault));
        if (t->isForced)
            addRow(tr("Forced"), yesNo(true));
        addRow(tr("Track number"), QString::number(t->trackId));
        return;
    }

    begin(asset->name, typeName(asset->type), theme::colorFor(asset->type));
    addHeading(tr("File"));
    addRow(tr("Path"), asset->path.isEmpty() ? tr("(no path: saved by the web app)") : asset->path,
           asset->path.isEmpty());
    if (!asset->path.isEmpty() && !QFileInfo::exists(asset->path))
        addRow(tr("Status"), tr("File not found"));
    addRow(tr("Size"), fmt::size(asset->size));
    addRow(tr("Type"), asset->mimeType);
    if (asset->duration)
        addRow(tr("Length"), fmt::time(*asset->duration));
    if (asset->width && asset->height)
        addRow(tr("Picture"), QStringLiteral("%1 × %2").arg(*asset->width).arg(*asset->height));
    if (asset->type == AssetType::Subtitle) {
        addRow(tr("Format"), asset->subtitleFormat.toUpper());
        if (asset->subtitleCueCount)
            addRow(tr("Cues"), QString::number(*asset->subtitleCueCount));
    }
    if (!asset->embeddedTracks.isEmpty()) {
        addHeading(tr("Streams"));
        for (const EmbeddedTrack &t : asset->embeddedTracks)
            addRow(toString(t.kind), QStringLiteral("%1 · %2").arg(embeddedTrackTitle(t), t.codec));
    }
    int tracks = 0;
    for (const Layer &l : project.layers)
        tracks += l.assetId == asset->id || l.subtitleAssetId == asset->id
                  || l.embeddedAssetId == asset->id;
    addHeading(tr("Timeline"));
    addRow(tr("Used by"), tr("%n track(s)", nullptr, tracks));
}

} // namespace vl
