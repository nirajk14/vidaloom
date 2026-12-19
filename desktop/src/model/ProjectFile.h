#pragma once

#include "Project.h"

namespace vl {

/** File-dialog filter for project files (JSON, same format as the web app). */
QString projectFileFilter();

/** Reads a project file. Throws std::runtime_error with a readable message. */
Project loadProjectFile(const QString &path);

/** Writes a project file atomically (no half-written file on failure). Throws std::runtime_error. */
void saveProjectFile(const Project &project, const QString &path);

} // namespace vl
