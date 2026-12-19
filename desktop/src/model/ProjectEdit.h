#pragma once

// Changes to a project, following the web app's project store
// (web/src/stores/projectStore.ts) so both apps build the same tracks.

#include "Project.h"

namespace vl {

/**
 * Adds an imported file and its tracks, as the web store's importMediaFile does:
 * one track for the file, plus, for a video, one track per audio and subtitle stream
 * inside it (first of each kind enabled unless that kind is already playing).
 * Lengthens the project if the file is longer. Returns the id of the file's own track.
 */
QString addImportedAsset(Project &project, const Asset &asset);

/** Adds another track for a file already in the project (its own picture, sound or
 *  text, not its streams). Returns the new track's id, or empty if there is no such file. */
QString addTrackForAsset(Project &project, const QString &assetId);

/** Adds a track for one audio or subtitle stream inside a file. Returns its id, or empty. */
QString addTrackForStream(Project &project, const QString &assetId, const QString &trackKey,
                          bool enable = true);

/** Removes a file and every track that uses it (as the web store's removeAsset). */
void removeAsset(Project &project, const QString &assetId);

/** Enables or disables a track; enabling an alternative track disables its alternatives. */
void setTrackEnabled(Project &project, const QString &layerId, bool enabled);

/** "Movie.eng.srt" -> "English", from common language tags in a file name. */
QString guessTrackLanguageLabel(const QString &fileName);

/** "English · Commentary", or "Track 3" when a stream has no language or name. */
QString embeddedTrackTitle(const EmbeddedTrack &track);

} // namespace vl
