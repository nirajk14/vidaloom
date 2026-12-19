#pragma once

#include "model/Project.h"

#include <QMainWindow>
#include <QStringList>

class QMenu;

namespace vl {
class FilesPanel;
class Inspector;
class MediaProbe;
class TimelineView;
} // namespace vl

// Top-level editor window, laid out like a video editor: Files on the left, the viewer
// in the middle, the inspector on the right and the timeline along the bottom. Every
// panel is a dock that can be moved, floated or closed; the layout is remembered.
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
    void buildMenusAndToolbar();
    void buildPanels();
    void resetLayout();

    void newProject();
    void openProject();
    bool save();
    bool saveAs();
    bool saveTo(const QString &path);
    void chooseFilesToImport();
    void importNext();
    void addToTimeline(const QString &assetId, const QString &trackKey);
    void removeFile(const QString &assetId);
    /** Asks to save unsaved changes; false = the user cancelled. */
    bool maybeSave();
    void setProject(const vl::Project &project, const QString &path);
    void projectChanged();
    void updateTitle();
    void addRecent(const QString &path);
    void updateRecentMenu();
    void showAbout();

    vl::Project m_project;
    QString m_projectPath;
    bool m_modified = false;

    vl::FilesPanel *m_files = nullptr;
    vl::TimelineView *m_timeline = nullptr;
    vl::Inspector *m_inspector = nullptr;
    QMenu *m_recentMenu = nullptr;
    QMenu *m_panelsMenu = nullptr;
    QByteArray m_defaultState;

    vl::MediaProbe *m_probe = nullptr;
    QStringList m_importQueue;
    QStringList m_importErrors;
    int m_importTotal = 0;
    bool m_importing = false;
};
