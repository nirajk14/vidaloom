#include "Project.h"

#include <QDateTime>
#include <QJsonArray>
#include <QUuid>

#include <stdexcept>

namespace vl {

namespace {

[[noreturn]] void fail(const QString &msg)
{
    throw std::runtime_error(msg.toStdString());
}

QString reqString(const QJsonObject &o, const char *key, const QString &where)
{
    const QJsonValue v = o.value(QLatin1String(key));
    if (!v.isString())
        fail(QStringLiteral("%1: \"%2\" is missing or not text.").arg(where, QLatin1String(key)));
    return v.toString();
}

void setOptional(QJsonObject &o, const char *key, const QString &value)
{
    if (value.isEmpty())
        o.remove(QLatin1String(key));
    else
        o.insert(QLatin1String(key), value);
}

template <typename T>
void setOptional(QJsonObject &o, const char *key, const std::optional<T> &value)
{
    if (value)
        o.insert(QLatin1String(key), *value);
    else
        o.remove(QLatin1String(key));
}

std::optional<double> optDouble(const QJsonObject &o, const char *key)
{
    const QJsonValue v = o.value(QLatin1String(key));
    return v.isDouble() ? std::optional<double>(v.toDouble()) : std::nullopt;
}

std::optional<int> optInt(const QJsonObject &o, const char *key)
{
    const QJsonValue v = o.value(QLatin1String(key));
    return v.isDouble() ? std::optional<int>(v.toInt()) : std::nullopt;
}

AssetType assetTypeFrom(const QString &s, const QString &where)
{
    if (s == u"video") return AssetType::Video;
    if (s == u"audio") return AssetType::Audio;
    if (s == u"subtitle") return AssetType::Subtitle;
    fail(QStringLiteral("%1: unknown asset type \"%2\".").arg(where, s));
}

TrackKind trackKindFrom(const QString &s)
{
    if (s == u"video") return TrackKind::Video;
    if (s == u"subtitle") return TrackKind::Subtitle;
    return TrackKind::Audio;
}

LayerType layerTypeFrom(const QString &s, const QString &where)
{
    if (s == u"video") return LayerType::Video;
    if (s == u"audio") return LayerType::Audio;
    if (s == u"caption") return LayerType::Caption;
    if (s == u"visualizer") return LayerType::Visualizer;
    fail(QStringLiteral("%1: unknown track type \"%2\".").arg(where, s));
}

// Same values as CaptionStyleSchema's defaults in the web app.
QJsonObject defaultCaptionStyle()
{
    return QJsonObject{
        {"fontSize", 54},
        {"fontFamily", R"(Arial, "Helvetica Neue", Helvetica, "Segoe UI", sans-serif)"},
        {"bold", true},
        {"textColor", "rgba(255, 255, 255, 1)"},
        {"textOpacity", 1},
        {"outlineColor", "rgba(0, 0, 0, 1)"},
        {"outlineWidth", 3},
        {"shadowDepth", 2},
        {"backgroundColor", "rgba(0, 0, 0, 0)"},
        {"backgroundOpacity", 0},
        {"textAlign", "center"},
        {"marginV", 0.055},
        {"padding", "4px 8px"},
        {"borderRadius", 4},
    };
}

} // namespace

QString toString(AssetType t)
{
    switch (t) {
    case AssetType::Video: return QStringLiteral("video");
    case AssetType::Audio: return QStringLiteral("audio");
    case AssetType::Subtitle: return QStringLiteral("subtitle");
    }
    return {};
}

QString toString(TrackKind k)
{
    switch (k) {
    case TrackKind::Video: return QStringLiteral("video");
    case TrackKind::Audio: return QStringLiteral("audio");
    case TrackKind::Subtitle: return QStringLiteral("subtitle");
    }
    return {};
}

QString toString(LayerType t)
{
    switch (t) {
    case LayerType::Video: return QStringLiteral("video");
    case LayerType::Audio: return QStringLiteral("audio");
    case LayerType::Caption: return QStringLiteral("caption");
    case LayerType::Visualizer: return QStringLiteral("visualizer");
    }
    return {};
}

QString toString(TrackRole r)
{
    return r == TrackRole::Alternative ? QStringLiteral("alternative")
                                       : QStringLiteral("concurrent");
}

QString newId()
{
    return QUuid::createUuid().toString(QUuid::WithoutBraces);
}

qint64 nowMs()
{
    return QDateTime::currentMSecsSinceEpoch();
}

/* EmbeddedTrack -------------------------------------------------------- */

QJsonObject EmbeddedTrack::toJson() const
{
    QJsonObject o = extra;
    o["key"] = key;
    o["kind"] = toString(kind);
    o["trackId"] = trackId;
    if (streamIndex >= 0)
        o["streamIndex"] = streamIndex;
    o["codec"] = codec;
    setOptional(o, "languageCode", languageCode);
    setOptional(o, "language", language);
    setOptional(o, "name", name);
    o["isDefault"] = isDefault;
    if (isForced)
        o["isForced"] = true;
    else
        o.remove("isForced");
    o["extractable"] = extractable;
    return o;
}

EmbeddedTrack EmbeddedTrack::fromJson(const QJsonObject &o)
{
    EmbeddedTrack t;
    t.extra = o;
    t.key = o["key"].toString();
    t.kind = trackKindFrom(o["kind"].toString());
    t.trackId = o["trackId"].toInt();
    t.streamIndex = o["streamIndex"].toInt(-1);
    t.codec = o["codec"].toString();
    t.languageCode = o["languageCode"].toString();
    t.language = o["language"].toString();
    t.name = o["name"].toString();
    t.isDefault = o["isDefault"].toBool();
    t.isForced = o["isForced"].toBool();
    t.extractable = o["extractable"].toBool(true);
    return t;
}

/* Asset ---------------------------------------------------------------- */

QJsonObject Asset::toJson() const
{
    QJsonObject o = extra;
    o["id"] = id;
    o["name"] = name;
    o["type"] = toString(type);
    o["mimeType"] = mimeType;
    o["size"] = static_cast<double>(size);
    setOptional(o, "duration", duration);
    setOptional(o, "width", width);
    setOptional(o, "height", height);
    setOptional(o, "path", path);
    setOptional(o, "subtitleContent", subtitleContent);
    setOptional(o, "subtitleFormat", subtitleFormat);
    setOptional(o, "subtitleCueCount", subtitleCueCount);
    if (embeddedTracks.isEmpty()) {
        o.remove("embeddedTracks");
    } else {
        QJsonArray tracks;
        for (const EmbeddedTrack &t : embeddedTracks)
            tracks.append(t.toJson());
        o["embeddedTracks"] = tracks;
    }
    o["createdAt"] = static_cast<double>(createdAt);
    return o;
}

Asset Asset::fromJson(const QJsonObject &o)
{
    Asset a;
    a.extra = o;
    a.id = reqString(o, "id", QStringLiteral("File"));
    const QString where = QStringLiteral("File \"%1\"").arg(o["name"].toString(a.id));
    a.name = reqString(o, "name", where);
    a.type = assetTypeFrom(reqString(o, "type", where), where);
    a.mimeType = o["mimeType"].toString();
    a.size = static_cast<qint64>(o["size"].toDouble());
    a.duration = optDouble(o, "duration");
    a.width = optInt(o, "width");
    a.height = optInt(o, "height");
    a.path = o["path"].toString();
    a.subtitleContent = o["subtitleContent"].toString();
    a.subtitleFormat = o["subtitleFormat"].toString();
    a.subtitleCueCount = optInt(o, "subtitleCueCount");
    for (const QJsonValue &v : o["embeddedTracks"].toArray())
        a.embeddedTracks.append(EmbeddedTrack::fromJson(v.toObject()));
    a.createdAt = static_cast<qint64>(o["createdAt"].toDouble());
    return a;
}

const EmbeddedTrack *Asset::findTrack(const QString &key) const
{
    for (const EmbeddedTrack &t : embeddedTracks)
        if (t.key == key)
            return &t;
    return nullptr;
}

/* Layer ---------------------------------------------------------------- */

QJsonObject Layer::toJson() const
{
    QJsonObject o = extra;
    o["id"] = id;
    o["name"] = name;
    o["type"] = toString(type);
    o["startTime"] = startTime;
    o["endTime"] = endTime;
    o["zIndex"] = zIndex;
    o["opacity"] = opacity;
    o["visible"] = visible;
    if (!o.contains("transform"))
        o["transform"] = QJsonObject{{"x", 0}, {"y", 0}, {"width", 1}, {"height", 1}};

    if (type == LayerType::Visualizer)
        return o; // not edited by this app yet: everything else stays as read

    if (type == LayerType::Video || type == LayerType::Audio) {
        o["assetId"] = assetId;
        o["sourceStartTime"] = sourceStartTime;
        o["volume"] = volume;
        o["muted"] = muted;
        o["playbackRate"] = playbackRate;
    } else {
        setOptional(o, "subtitleAssetId", subtitleAssetId);
        if (!o.contains("style"))
            o["style"] = defaultCaptionStyle();
    }
    o["offset"] = offset;
    if (segments) {
        QJsonArray arr;
        for (const Segment &s : *segments)
            arr.append(QJsonObject{{"id", s.id}, {"start", s.start}, {"end", s.end}});
        o["segments"] = arr;
    } else {
        o.remove("segments");
    }

    if (type == LayerType::Audio || type == LayerType::Caption) {
        o["trackRole"] = toString(trackRole);
        setOptional(o, "language", language);
        o["includeInExport"] = includeInExport;
        if (hasEmbeddedSource())
            o["embeddedSource"] =
                QJsonObject{{"assetId", embeddedAssetId}, {"trackKey", embeddedTrackKey}};
        else
            o.remove("embeddedSource");
    }
    return o;
}

Layer Layer::fromJson(const QJsonObject &o)
{
    Layer l;
    l.extra = o;
    l.id = reqString(o, "id", QStringLiteral("Track"));
    const QString where = QStringLiteral("Track \"%1\"").arg(o["name"].toString(l.id));
    l.name = reqString(o, "name", where);
    l.type = layerTypeFrom(reqString(o, "type", where), where);
    l.startTime = o["startTime"].toDouble();
    l.endTime = o["endTime"].toDouble();
    l.zIndex = o["zIndex"].toInt();
    l.opacity = o["opacity"].toDouble(1);
    l.visible = o["visible"].toBool(true);
    l.assetId = o["assetId"].toString();
    l.sourceStartTime = o["sourceStartTime"].toDouble();
    l.volume = o["volume"].toDouble(1);
    l.muted = o["muted"].toBool();
    l.playbackRate = o["playbackRate"].toDouble(1);
    l.subtitleAssetId = o["subtitleAssetId"].toString();
    l.offset = o["offset"].toDouble();
    if (o["segments"].isArray()) {
        QList<Segment> segs;
        for (const QJsonValue &v : o["segments"].toArray()) {
            const QJsonObject s = v.toObject();
            segs.append({s["id"].toString(), s["start"].toDouble(), s["end"].toDouble()});
        }
        l.segments = segs;
    }
    // Defaults as in the web schema: captions are alternatives, audio is concurrent
    const QString role = o["trackRole"].toString(
        l.type == LayerType::Caption ? QStringLiteral("alternative") : QStringLiteral("concurrent"));
    l.trackRole = role == u"alternative" ? TrackRole::Alternative : TrackRole::Concurrent;
    l.language = o["language"].toString();
    l.includeInExport = o["includeInExport"].toBool(true);
    const QJsonObject src = o["embeddedSource"].toObject();
    l.embeddedAssetId = src["assetId"].toString();
    l.embeddedTrackKey = src["trackKey"].toString();
    return l;
}

/* Project -------------------------------------------------------------- */

Project Project::createDefault(const QString &name)
{
    Project p;
    p.id = newId();
    p.name = name;
    p.createdAt = p.updatedAt = nowMs();
    return p;
}

QJsonObject Project::toJson() const
{
    QJsonObject o = extra;
    o["id"] = id;
    o["version"] = kVersion;
    o["name"] = name;

    QJsonObject s = settings.extra;
    s["width"] = settings.width;
    s["height"] = settings.height;
    s["fps"] = settings.fps;
    s["duration"] = settings.duration;
    s["backgroundColor"] = settings.backgroundColor;
    o["settings"] = s;

    QJsonArray a;
    for (const Asset &asset : assets)
        a.append(asset.toJson());
    o["assets"] = a;

    QJsonArray l;
    for (const Layer &layer : layers)
        l.append(layer.toJson());
    o["layers"] = l;

    o["createdAt"] = static_cast<double>(createdAt);
    o["updatedAt"] = static_cast<double>(updatedAt);
    return o;
}

Project Project::fromJson(const QJsonObject &o)
{
    if (!o["version"].isDouble())
        fail(QStringLiteral("This is not a VidaLoom project (no version)."));
    const int version = o["version"].toInt();
    if (version != kVersion)
        fail(QStringLiteral("Project version %1 is not supported (this app reads version %2).")
                 .arg(version)
                 .arg(kVersion));

    Project p;
    p.extra = o;
    p.id = reqString(o, "id", QStringLiteral("Project"));
    p.name = reqString(o, "name", QStringLiteral("Project"));

    const QJsonObject s = o["settings"].toObject();
    p.settings.extra = s;
    p.settings.width = s["width"].toInt(1920);
    p.settings.height = s["height"].toInt(1080);
    p.settings.fps = s["fps"].toInt(30);
    p.settings.duration = s["duration"].toDouble(10);
    p.settings.backgroundColor = s["backgroundColor"].toString(QStringLiteral("#000000"));

    if (!o["assets"].isArray() || !o["layers"].isArray())
        fail(QStringLiteral("The project has no file or track list."));
    for (const QJsonValue &v : o["assets"].toArray())
        p.assets.append(Asset::fromJson(v.toObject()));
    for (const QJsonValue &v : o["layers"].toArray())
        p.layers.append(Layer::fromJson(v.toObject()));

    p.createdAt = static_cast<qint64>(o["createdAt"].toDouble());
    p.updatedAt = static_cast<qint64>(o["updatedAt"].toDouble());
    return p;
}

const Asset *Project::findAsset(const QString &assetId) const
{
    for (const Asset &a : assets)
        if (a.id == assetId)
            return &a;
    return nullptr;
}

void Project::touch()
{
    updatedAt = nowMs();
}

} // namespace vl
