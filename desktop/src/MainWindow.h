#pragma once

#include "model/Project.h"

#include <QMainWindow>
#include <QStringList>

namespace vl {
class MediaProbe;
class TrackList;
} // namespace vl

// Top-level editor window: the project, its track list, and the File menu. The player
// and timeline come in later desktop milestones (D3, D4).
class MainWindow : public QMainWindow
{
    Q_OBJECT

public:
    explicit MainWindow(QWidget *parent = nullptr);

    /** Imports files one after another, in the given order (tracks follow that order). */
    void importFiles(const QStringList &paths);
    /** Opens a project file; returns false (after telling the user) if it can't be read. */
    bool openProjectFile(const QString &path);

protected:
    void closeEvent(QCloseEvent *event) override;
    void dragEnterEvent(QDragEnterEvent *event) override;
    void dropEvent(QDropEvent *event) override;

private:
    void newProject();
    void openProject();
    bool save();
    bool saveAs();
    bool saveTo(const QString &path);
    void chooseFilesToImport();
    void importNext();
    /** Asks to save unsaved changes; false = the user cancelled. */
    bool maybeSave();
    void setProject(const vl::Project &project, const QString &path);
    void projectChanged();
    void updateTitle();
    void showAbout();

    vl::Project m_project;
    QString m_projectPath;
    bool m_modified = false;

    vl::TrackList *m_tracks = nullptr;
    vl::MediaProbe *m_probe = nullptr;
    QStringList m_importQueue;
    QStringList m_importErrors;
    int m_importTotal = 0;
    bool m_importing = false;
};
