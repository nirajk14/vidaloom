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

/** Enables or disables a track; enabling an alternative track disables its alternatives. */
void setTrackEnabled(Project &project, const QString &layerId, bool enabled);

/** "Movie.eng.srt" -> "English", from common language tags in a file name. */
QString guessTrackLanguageLabel(const QString &fileName);

/** "English · Commentary", or "Track 3" when a stream has no language or name. */
QString embeddedTrackTitle(const EmbeddedTrack &track);

} // namespace vl
