#pragma once

// The project model, shared with the web app: the JSON written here follows
// web/src/types/project.ts (CompositionProjectSchema, version 1), so a project opens in
// either app.
//
// Every object keeps the JSON it was read from in `extra`; writing starts from that and
// overwrites the fields this app knows, so fields it doesn't use yet (caption style,
// segments of tracks it can't edit, the bin...) survive a load/save round trip.

#include <QJsonObject>
#include <QList>
#include <QString>

#include <optional>

namespace vl {

enum class AssetType { Video, Audio, Subtitle };
enum class TrackKind { Video, Audio, Subtitle }; // kind of a stream inside a file
enum class LayerType { Video, Audio, Caption, Visualizer };
enum class TrackRole { Concurrent, Alternative };

QString toString(AssetType t);
QString toString(TrackKind k);
QString toString(LayerType t);
QString toString(TrackRole r);

/** A stream inside a media file (e.g. one of several audio languages in an MKV). */
struct EmbeddedTrack
{
    QString key; // unique within the asset: "<kind>-<trackId>"
    TrackKind kind = TrackKind::Audio;
    int trackId = 0; // container track number
    int streamIndex = -1; // FFmpeg stream index (desktop only; -1 = unknown)
    QString codec;
    QString languageCode;
    QString language;
    QString name;
    bool isDefault = false;
    bool isForced = false;
    bool extractable = true;
    QJsonObject extra;

    QJsonObject toJson() const;
    static EmbeddedTrack fromJson(const QJsonObject &o);
};

/** A media or subtitle file in the project. */
struct Asset
{
    QString id;
    QString name;
    AssetType type = AssetType::Video;
    QString mimeType;
    qint64 size = 0;
    std::optional<double> duration; // seconds
    std::optional<int> width;
    std::optional<int> height;
    /** Absolute path of the file. Desktop only: web projects have none (files are uploads). */
    QString path;
    QString subtitleContent;
    QString subtitleFormat; // srt, vtt, ass, ssa, lrc, sub
    std::optional<int> subtitleCueCount;
    QList<EmbeddedTrack> embeddedTracks;
    qint64 createdAt = 0;
    QJsonObject extra;

    QJsonObject toJson() const;
    static Asset fromJson(const QJsonObject &o);
    const EmbeddedTrack *findTrack(const QString &key) const;
};

/** A kept part of a track, in track time. */
struct Segment
{
    QString id;
    double start = 0;
    double end = 0;
};

/** A track on the timeline. One struct for every type; fields not used by a type are ignored. */
struct Layer
{
    QString id;
    QString name;
    LayerType type = LayerType::Video;
    double startTime = 0;
    double endTime = 0;
    int zIndex = 0;
    double opacity = 1;
    bool visible = true; // enabled in the preview
    // video / audio
    QString assetId;
    double sourceStartTime = 0;
    double volume = 1;
    bool muted = false;
    double playbackRate = 1;
    // caption
    QString subtitleAssetId;
    // video / audio / caption
    double offset = 0;
    std::optional<QList<Segment>> segments; // absent = the whole track
    // audio / caption
    TrackRole trackRole = TrackRole::Concurrent;
    QString language;
    bool includeInExport = true;
    QString embeddedAssetId; // embeddedSource.assetId
    QString embeddedTrackKey; // embeddedSource.trackKey
    QJsonObject extra;

    QJsonObject toJson() const;
    static Layer fromJson(const QJsonObject &o);
    bool hasEmbeddedSource() const { return !embeddedAssetId.isEmpty(); }
};

struct CompositionSettings
{
    int width = 1920;
    int height = 1080;
    int fps = 30;
    double duration = 10;
    QString backgroundColor = QStringLiteral("#000000");
    QJsonObject extra;
};

struct Project
{
    static constexpr int kVersion = 1;

    QString id;
    QString name = QStringLiteral("Untitled Project");
    CompositionSettings settings;
    QList<Asset> assets;
    QList<Layer> layers;
    qint64 createdAt = 0;
    qint64 updatedAt = 0;
    QJsonObject extra; // deletedSegments (the bin) and anything newer

    static Project createDefault(const QString &name = QStringLiteral("Untitled Project"));

    QJsonObject toJson() const;
    /** Throws std::runtime_error with a readable message if the JSON is not a project. */
    static Project fromJson(const QJsonObject &o);

    const Asset *findAsset(const QString &id) const;
    void touch();
};

QString newId();
qint64 nowMs();

} // namespace vl
