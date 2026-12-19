#pragma once

// Reads media files with FFprobe from tools/ (the same engine the web app's server uses)
// and turns the result into project assets.

#include "model/Project.h"

#include <QJsonObject>
#include <QObject>
#include <QString>

#include <functional>

class QProcess;

namespace vl {

/** Path of an FFmpeg tool ("ffmpeg" or "ffprobe"): $FFMPEG_PATH / $FFPROBE_PATH, then
 *  tools/ffmpeg/bin next to the app or in a parent folder (the repo), then PATH. */
QString findFfTool(const QString &name);

/** Whether a file name looks like a subtitle or lyrics file the app reads as text. */
bool isSubtitleFileName(const QString &fileName);

/**
 * Builds an asset from FFprobe's JSON (-show_streams -show_format). Throws
 * std::runtime_error if the file has nothing the editor can use.
 */
Asset assetFromProbe(const QString &path, const QJsonObject &probe);

/** Builds a subtitle asset by reading the file as text. Throws std::runtime_error. */
Asset subtitleAssetFromFile(const QString &path);

/** Turns one file into an asset in the background (FFprobe runs as a child process). */
class MediaProbe : public QObject
{
    Q_OBJECT

public:
    using Done = std::function<void(const Asset &asset, const QString &error)>;

    explicit MediaProbe(QObject *parent = nullptr);

    /** Calls done on this thread, with an asset or an error message. */
    void probe(const QString &path, Done done);

    /** Blocking version, for the command line. */
    static Asset probeNow(const QString &path);

private:
    static QStringList probeArgs(const QString &path);
};

} // namespace vl
