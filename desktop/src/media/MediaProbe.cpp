#include "MediaProbe.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QLocale>
#include <QMimeDatabase>
#include <QProcess>
#include <QProcessEnvironment>
#include <QRegularExpression>
#include <QStandardPaths>
#include <QStringDecoder>

#include <stdexcept>

namespace vl {

namespace {

[[noreturn]] void fail(const QString &msg)
{
    throw std::runtime_error(msg.toStdString());
}

QString exeName(const QString &name)
{
#ifdef Q_OS_WIN
    return name + QStringLiteral(".exe");
#else
    return name;
#endif
}

/** "eng" / "en" -> "English"; empty for "und" and unknown codes. */
QString languageLabel(const QString &code)
{
    const QString lower = code.toLower();
    if (lower.isEmpty() || lower == u"und" || lower == u"zxx" || lower == u"mul")
        return {};
    const QLocale::Language lang = QLocale::codeToLanguage(lower, QLocale::AnyLanguageCode);
    if (lang == QLocale::AnyLanguage || lang == QLocale::C)
        return code;
    return QLocale::languageToString(lang);
}

QString audioCodecLabel(const QString &codec)
{
    static const QHash<QString, QString> labels{
        {"aac", "AAC"},     {"opus", "Opus"},     {"mp3", "MP3"},      {"flac", "FLAC"},
        {"vorbis", "Vorbis"}, {"ac3", "AC-3"},    {"eac3", "E-AC-3"},  {"dts", "DTS"},
        {"truehd", "TrueHD"}, {"alac", "ALAC"},   {"mp2", "MP2"},
    };
    if (codec.startsWith(u"pcm"))
        return QStringLiteral("PCM");
    return labels.value(codec, codec.toUpper());
}

QString subtitleCodecLabel(const QString &codec)
{
    static const QHash<QString, QString> labels{
        {"subrip", "SRT"},           {"srt", "SRT"},         {"ass", "ASS"},
        {"ssa", "SSA"},              {"webvtt", "WebVTT"},   {"mov_text", "MP4 text"},
        {"hdmv_pgs_subtitle", "PGS"}, {"dvd_subtitle", "VobSub"}, {"dvb_subtitle", "DVB"},
    };
    return labels.value(codec, codec.toUpper());
}

QString videoCodecLabel(const QString &codec)
{
    static const QHash<QString, QString> labels{
        {"h264", "H.264"}, {"hevc", "HEVC"}, {"av1", "AV1"}, {"vp9", "VP9"}, {"vp8", "VP8"},
        {"mpeg4", "MPEG-4"}, {"mpeg2video", "MPEG-2"},
    };
    return labels.value(codec, codec.toUpper());
}

bool isCoverArt(const QJsonObject &stream)
{
    return stream["disposition"].toObject()["attached_pic"].toInt() == 1;
}

/** The container's own track number: MP4 gives it as "id" (e.g. "0x1"); Matroska
 *  numbers tracks from 1 in stream order. */
int containerTrackId(const QJsonObject &stream)
{
    const QString id = stream["id"].toString();
    bool ok = false;
    const int n = id.startsWith(u"0x") ? id.mid(2).toInt(&ok, 16) : id.toInt(&ok);
    return ok ? n : stream["index"].toInt() + 1;
}

double numberField(const QJsonObject &o, const char *key)
{
    // FFprobe writes most numbers as strings
    const QJsonValue v = o.value(QLatin1String(key));
    return v.isString() ? v.toString().toDouble() : v.toDouble();
}

QString decodeText(const QByteArray &bytes)
{
    QStringDecoder utf(QStringDecoder::Utf8);
    // Byte-order marks (UTF-16 subtitle files are common from Windows tools)
    if (auto bom = QStringConverter::encodingForData(bytes)) {
        QStringDecoder dec(*bom);
        return dec.decode(bytes);
    }
    QString text = utf.decode(bytes);
    if (!utf.hasError())
        return text;
    QStringDecoder legacy(QStringDecoder::System);
    return legacy.decode(bytes);
}

} // namespace

QString findFfTool(const QString &name)
{
    const QString envName = name == u"ffmpeg" ? QStringLiteral("FFMPEG_PATH")
                                               : QStringLiteral("FFPROBE_PATH");
    const QString fromEnv = QProcessEnvironment::systemEnvironment().value(envName);
    if (!fromEnv.isEmpty())
        return fromEnv;

    // tools/ffmpeg/bin next to the app, or in a parent folder (desktop/build/Debug -> repo)
    QDir dir(QCoreApplication::applicationDirPath());
    for (int depth = 0; depth < 6; ++depth) {
        const QString candidate =
            dir.filePath(QStringLiteral("tools/ffmpeg/bin/") + exeName(name));
        if (QFileInfo::exists(candidate))
            return candidate;
        if (!dir.cdUp())
            break;
    }
    const QString onPath = QStandardPaths::findExecutable(name);
    return onPath.isEmpty() ? name : onPath;
}

bool isSubtitleFileName(const QString &fileName)
{
    static const QStringList exts{"srt", "vtt", "ass", "ssa", "lrc", "sub"};
    return exts.contains(QFileInfo(fileName).suffix().toLower());
}

Asset assetFromProbe(const QString &path, const QJsonObject &probe)
{
    const QFileInfo info(path);
    const QJsonArray streams = probe["streams"].toArray();
    const QJsonObject format = probe["format"].toObject();

    Asset asset;
    asset.id = newId();
    asset.name = info.fileName();
    asset.path = QDir::toNativeSeparators(info.absoluteFilePath());
    asset.size = info.size();
    asset.mimeType = QMimeDatabase().mimeTypeForFile(info, QMimeDatabase::MatchExtension).name();
    asset.createdAt = nowMs();

    const QJsonObject *firstVideo = nullptr;
    bool hasAudio = false;
    double longestStream = 0;
    // Kept in a list so firstVideo can point into it
    QList<QJsonObject> objs;
    for (const QJsonValue &v : streams)
        objs.append(v.toObject());
    for (const QJsonObject &s : objs) {
        const QString type = s["codec_type"].toString();
        if (type == u"video" && !isCoverArt(s) && !firstVideo)
            firstVideo = &s;
        hasAudio |= type == u"audio";
        longestStream = std::max(longestStream, numberField(s, "duration"));
    }

    if (firstVideo)
        asset.type = AssetType::Video;
    else if (hasAudio)
        asset.type = AssetType::Audio;
    else
        fail(QStringLiteral("\"%1\" has no video or audio.").arg(asset.name));

    const double duration = numberField(format, "duration");
    if (duration > 0 || longestStream > 0)
        asset.duration = duration > 0 ? duration : longestStream;
    if (firstVideo) {
        const int w = (*firstVideo)["width"].toInt();
        const int h = (*firstVideo)["height"].toInt();
        if (w > 0 && h > 0) {
            asset.width = w;
            asset.height = h;
        }
    }

    // The web app lists the streams of video files only; so does this one
    if (asset.type == AssetType::Video) {
        for (const QJsonObject &s : objs) {
            const QString type = s["codec_type"].toString();
            TrackKind kind;
            if (type == u"video" && !isCoverArt(s))
                kind = TrackKind::Video;
            else if (type == u"audio")
                kind = TrackKind::Audio;
            else if (type == u"subtitle")
                kind = TrackKind::Subtitle;
            else
                continue; // cover art, attachments (fonts), data

            const QString codec = s["codec_name"].toString();
            const QJsonObject tags = s["tags"].toObject();
            const QJsonObject disp = s["disposition"].toObject();

            EmbeddedTrack t;
            t.kind = kind;
            t.trackId = containerTrackId(s);
            t.streamIndex = s["index"].toInt();
            t.key = toString(kind) + QLatin1Char('-') + QString::number(t.trackId);
            t.codec = kind == TrackKind::Audio      ? audioCodecLabel(codec)
                      : kind == TrackKind::Subtitle ? subtitleCodecLabel(codec)
                                                    : videoCodecLabel(codec);
            t.languageCode = tags["language"].toString();
            t.language = languageLabel(t.languageCode);
            t.name = tags["title"].toString();
            t.isDefault = disp["default"].toInt() == 1;
            t.isForced = disp["forced"].toInt() == 1;
            t.extractable = true; // libmpv plays every stream straight from the file
            asset.embeddedTracks.append(t);
        }
    }
    return asset;
}

Asset subtitleAssetFromFile(const QString &path)
{
    const QFileInfo info(path);
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly))
        fail(QStringLiteral("Can't read \"%1\": %2").arg(info.fileName(), file.errorString()));
    const QString text = decodeText(file.readAll()).replace(QLatin1String("\r\n"), QLatin1String("\n"));
    const QString trimmed = text.trimmed();
    if (trimmed.isEmpty())
        fail(QStringLiteral("The subtitle file \"%1\" is empty.").arg(info.fileName()));

    // Same detection as the web app's extractSubtitleData (proper parsing comes in D2)
    const QString ext = info.suffix().toLower();
    QString format;
    int cues = 1;
    if (ext == u"vtt" || trimmed.startsWith(u"WEBVTT")) {
        format = QStringLiteral("vtt");
        cues = std::max(1, int(trimmed.count(QLatin1String("-->"))));
    } else if (ext == u"ass" || ext == u"ssa" || trimmed.contains(u"[Events]")
               || trimmed.contains(u"[Script Info]")) {
        format = ext == u"ssa" ? QStringLiteral("ssa") : QStringLiteral("ass");
        int dialogue = 0;
        for (const QString &line : trimmed.split(QLatin1Char('\n')))
            dialogue += line.trimmed().startsWith(u"Dialogue:");
        cues = std::max(1, dialogue);
    } else if (ext == u"lrc" || QRegularExpression(R"(\[\d{2}:\d{2})").match(trimmed).hasMatch()) {
        format = QStringLiteral("lrc");
        cues = std::max(1, int(trimmed.count(QRegularExpression(R"(\[\d{2}:\d{2})"))));
    } else if (ext == u"sub" || QRegularExpression(R"(\{\d+\}\{\d+\})").match(trimmed).hasMatch()) {
        format = QStringLiteral("sub");
        cues = std::max(1, int(trimmed.count(QRegularExpression(R"(\{\d+\}\{\d+\})"))));
    } else {
        if (!trimmed.contains(u"-->"))
            fail(QStringLiteral("\"%1\" has no subtitle timestamps (such as "
                                "\"00:00:01,000 --> 00:00:04,000\").")
                     .arg(info.fileName()));
        format = QStringLiteral("srt");
        cues = std::max(1, int(trimmed.count(QLatin1String("-->"))));
    }

    Asset asset;
    asset.id = newId();
    asset.name = info.fileName();
    asset.type = AssetType::Subtitle;
    asset.path = QDir::toNativeSeparators(info.absoluteFilePath());
    asset.size = info.size();
    asset.mimeType = QStringLiteral("text/plain");
    asset.subtitleContent = trimmed;
    asset.subtitleFormat = format;
    asset.subtitleCueCount = cues;
    asset.createdAt = nowMs();
    return asset;
}

/* MediaProbe ----------------------------------------------------------- */

MediaProbe::MediaProbe(QObject *parent) : QObject(parent) {}

QStringList MediaProbe::probeArgs(const QString &path)
{
    return {"-v", "error", "-show_streams", "-show_format", "-of", "json", path};
}

namespace {

Asset assetFromProcessOutput(const QString &path, const QByteArray &out)
{
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(out, &err);
    if (!doc.isObject())
        fail(QStringLiteral("FFprobe gave unreadable output: %1").arg(err.errorString()));
    return assetFromProbe(path, doc.object());
}

QString probeFailure(const QString &path, QProcess &proc)
{
    const QString name = QFileInfo(path).fileName();
    if (proc.error() == QProcess::FailedToStart)
        return QStringLiteral("FFprobe was not found (looked in tools/ffmpeg/bin and on PATH).");
    // The last line is the reason ("<path>: Invalid data found..."); earlier lines are
    // decoder chatter such as "[mov,mp4,... @ 0x...] moov atom not found"
    const QStringList lines = QString::fromUtf8(proc.readAllStandardError())
                                  .split(QLatin1Char('\n'), Qt::SkipEmptyParts);
    QString reason = lines.isEmpty() ? QString() : lines.last().trimmed();
    if (reason.startsWith(path + u": "))
        reason = reason.mid(path.size() + 2);
    if (reason.isEmpty())
        return QStringLiteral("FFprobe can't read \"%1\".").arg(name);
    return QStringLiteral("FFprobe can't read \"%1\": %2").arg(name, reason);
}

} // namespace

void MediaProbe::probe(const QString &path, Done done)
{
    if (!QFileInfo(path).isFile()) {
        done({}, QStringLiteral("\"%1\" is not a file.").arg(path));
        return;
    }
    if (QFileInfo(path).size() == 0) {
        done({}, QStringLiteral("\"%1\" is empty (0 bytes).").arg(QFileInfo(path).fileName()));
        return;
    }
    if (isSubtitleFileName(path)) {
        try {
            done(subtitleAssetFromFile(path), {});
        } catch (const std::exception &e) {
            done({}, QString::fromUtf8(e.what()));
        }
        return;
    }

    auto *proc = new QProcess(this);
    connect(proc, &QProcess::finished, this, [proc, path, done](int code, QProcess::ExitStatus status) {
        proc->deleteLater();
        if (status != QProcess::NormalExit || code != 0) {
            done({}, probeFailure(path, *proc));
            return;
        }
        try {
            done(assetFromProcessOutput(path, proc->readAllStandardOutput()), {});
        } catch (const std::exception &e) {
            done({}, QString::fromUtf8(e.what()));
        }
    });
    connect(proc, &QProcess::errorOccurred, this, [proc, path, done](QProcess::ProcessError e) {
        if (e != QProcess::FailedToStart)
            return; // other errors end in finished()
        proc->deleteLater();
        done({}, probeFailure(path, *proc));
    });
    proc->start(findFfTool(QStringLiteral("ffprobe")), probeArgs(path));
}

Asset MediaProbe::probeNow(const QString &path)
{
    if (!QFileInfo(path).isFile())
        fail(QStringLiteral("\"%1\" is not a file.").arg(path));
    if (isSubtitleFileName(path))
        return subtitleAssetFromFile(path);

    QProcess proc;
    proc.start(findFfTool(QStringLiteral("ffprobe")), probeArgs(path));
    if (!proc.waitForFinished(60000) || proc.exitStatus() != QProcess::NormalExit
        || proc.exitCode() != 0)
        fail(probeFailure(path, proc));
    return assetFromProcessOutput(path, proc.readAllStandardOutput());
}

} // namespace vl
