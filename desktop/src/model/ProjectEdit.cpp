#include "ProjectEdit.h"

#include <QRegularExpression>
#include <QStringList>

#include <cmath>

namespace vl {

namespace {

bool isAlternative(const Layer &l)
{
    return (l.type == LayerType::Audio || l.type == LayerType::Caption)
           && l.trackRole == TrackRole::Alternative;
}

Layer baseLayer(LayerType type, const QString &name, double endTime, int zIndex)
{
    Layer l;
    l.id = newId();
    l.type = type;
    l.name = name;
    l.startTime = 0;
    l.endTime = endTime;
    l.zIndex = zIndex;
    return l;
}

} // namespace

QString guessTrackLanguageLabel(const QString &fileName)
{
    // Same patterns, in the same order, as the web app's guessTrackLanguageLabel
    static const QList<QPair<QRegularExpression, QString>> patterns = [] {
        const auto re = [](const char *words) {
            return QRegularExpression(
                QStringLiteral("(^|[^a-z])(%1)([^a-z]|$)").arg(QLatin1String(words)),
                QRegularExpression::CaseInsensitiveOption);
        };
        return QList<QPair<QRegularExpression, QString>>{
            {re("nep|nepali|ne"), QStringLiteral("Nepali")},
            {re("jp|jpn|japanese|ja"), QStringLiteral("Japanese")},
            {re("eng|english|en"), QStringLiteral("English")},
            {re("hin|hindi|hi"), QStringLiteral("Hindi")},
            {re("esp|spa|spanish|es"), QStringLiteral("Spanish")},
            {re("fre|fra|french|fr"), QStringLiteral("French")},
            {re("kor|korean|ko"), QStringLiteral("Korean")},
            {re("bgm|music|instrumental"), QStringLiteral("Background Music")},
        };
    }();
    for (const auto &[regex, label] : patterns)
        if (regex.match(fileName).hasMatch())
            return label;
    return {};
}

QString embeddedTrackTitle(const EmbeddedTrack &track)
{
    QStringList parts;
    if (!track.language.isEmpty())
        parts << track.language;
    if (!track.name.isEmpty())
        parts << track.name;
    if (parts.isEmpty())
        parts << QStringLiteral("Track %1").arg(track.trackId);
    return parts.join(QStringLiteral(" · "));
}

void setTrackEnabled(Project &project, const QString &layerId, bool enabled)
{
    const Layer *target = nullptr;
    for (const Layer &l : project.layers)
        if (l.id == layerId)
            target = &l;
    if (!target)
        return;
    const LayerType type = target->type;
    const bool alternative = isAlternative(*target);

    for (Layer &l : project.layers) {
        if (l.id == layerId)
            l.visible = enabled;
        else if (enabled && alternative && l.type == type && isAlternative(l))
            l.visible = false;
    }
    project.touch();
}

QString addImportedAsset(Project &project, const Asset &asset)
{
    project.assets.append(asset);
    if (asset.duration && *asset.duration > project.settings.duration)
        project.settings.duration = std::ceil(*asset.duration);

    const double length = asset.duration.value_or(project.settings.duration);
    const QString language = guessTrackLanguageLabel(asset.name);

    Layer layer;
    switch (asset.type) {
    case AssetType::Video:
        layer = baseLayer(LayerType::Video, QStringLiteral("Video: ") + asset.name, length,
                          project.layers.size());
        layer.assetId = asset.id;
        break;
    case AssetType::Audio:
        layer = baseLayer(LayerType::Audio, QStringLiteral("Audio: ") + asset.name, length,
                          project.layers.size());
        layer.assetId = asset.id;
        layer.trackRole = TrackRole::Concurrent;
        layer.language = language;
        break;
    case AssetType::Subtitle:
        layer = baseLayer(LayerType::Caption, QStringLiteral("Captions: ") + asset.name,
                          project.settings.duration, project.layers.size());
        layer.subtitleAssetId = asset.id;
        layer.trackRole = TrackRole::Alternative;
        layer.language = language;
        break;
    }
    project.layers.append(layer);
    // A newly added alternative track becomes the active one among its alternatives
    setTrackEnabled(project, layer.id, true);

    // Every audio and subtitle stream of a video becomes a track right away, in file
    // order. Track 0 of each kind is enabled unless that kind is already enabled.
    if (asset.type == AssetType::Video) {
        bool audioOn = false, captionOn = false;
        for (const Layer &l : project.layers) {
            if (!l.visible)
                continue;
            audioOn |= l.type == LayerType::Audio;
            captionOn |= l.type == LayerType::Caption;
        }
        bool firstAudio = true, firstSubtitle = true;

        for (const EmbeddedTrack &track : asset.embeddedTracks) {
            if (track.kind == TrackKind::Video)
                continue;
            const bool isAudio = track.kind == TrackKind::Audio;
            bool &first = isAudio ? firstAudio : firstSubtitle;
            const bool enable = first && !(isAudio ? audioOn : captionOn);
            first = false;

            const QString title = embeddedTrackTitle(track);
            Layer t = baseLayer(isAudio ? LayerType::Audio : LayerType::Caption,
                                (isAudio ? QStringLiteral("Audio: ") : QStringLiteral("Captions: "))
                                    + title,
                                length, project.layers.size());
            t.visible = false;
            t.language = track.language;
            t.trackRole = TrackRole::Alternative;
            t.offset = layer.offset; // embedded streams share the video's clock
            t.embeddedAssetId = asset.id;
            t.embeddedTrackKey = track.key;
            if (isAudio) {
                // Plays straight from the container (libmpv reads every stream)
                t.assetId = asset.id;
                t.sourceStartTime = layer.sourceStartTime;
            }
            project.layers.append(t);
            if (enable)
                setTrackEnabled(project, t.id, true);
        }
    }

    project.touch();
    return layer.id;
}

} // namespace vl
