#include "MainWindow.h"

#include "media/MediaProbe.h"
#include "model/ProjectEdit.h"
#include "model/ProjectFile.h"
#include "ui/FilesPanel.h"
#include "ui/Inspector.h"
#include "ui/Theme.h"
#include "ui/TimelineView.h"

#include <QApplication>
#include <QCloseEvent>
#include <QDir>
#include <QDockWidget>
#include <QFileDialog>
#include <QFileInfo>
#include <QMenuBar>
#include <QMessageBox>
#include <QMimeData>
#include <QPainter>
#include <QSettings>
#include <QStatusBar>
#include <QStyle>
#include <QTimer>
#include <QToolBar>

#include <mpv/client.h>

namespace {

constexpr int kMaxRecent = 10;

// libmpv's client API version as "major.minor".
QString mpvApiVersion()
{
    const unsigned long v = mpv_client_api_version();
    return QStringLiteral("%1.%2").arg(v >> 16).arg(v & 0xffff);
}

QString lastDir(const char *key)
{
    return QSettings().value(QLatin1String(key), QDir::homePath()).toString();
}

void rememberDir(const char *key, const QString &file)
{
    QSettings().setValue(QLatin1String(key), QFileInfo(file).absolutePath());
}

/** The picture area. Playback comes in D3; until then it shows the output frame. */
class ViewerPlaceholder : public QWidget
{
public:
    explicit ViewerPlaceholder(const vl::Project *project, QWidget *parent = nullptr)
        : QWidget(parent), m_project(project)
    {
        setMinimumSize(320, 180);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.fillRect(rect(), QColor(0x12, 0x13, 0x15));
        const double aspect = double(m_project->settings.width) / m_project->settings.height;
        QRect frame = rect().adjusted(16, 16, -16, -16);
        if (frame.width() > frame.height() * aspect)
            frame.setWidth(int(frame.height() * aspect));
        else
            frame.setHeight(int(frame.width() / aspect));
        frame.moveCenter(rect().center());
        p.fillRect(frame, Qt::black);
        p.setPen(vl::theme::border());
        p.drawRect(frame.adjusted(0, 0, -1, -1));
        p.setPen(vl::theme::textDim());
        p.drawText(frame, Qt::AlignCenter,
                   QObject::tr("Viewer\n%1 × %2 · %3 fps\n\nPlayback comes in the next steps")
                       .arg(m_project->settings.width)
                       .arg(m_project->settings.height)
                       .arg(m_project->settings.fps));
    }

private:
    const vl::Project *m_project;
};

QDockWidget *makeDock(const QString &title, const QString &name, QWidget *content, QWidget *parent)
{
    auto *dock = new QDockWidget(title, parent);
    dock->setObjectName(name); // for saveState()
    dock->setWidget(content);
    dock->setFeatures(QDockWidget::DockWidgetMovable | QDockWidget::DockWidgetFloatable
                      | QDockWidget::DockWidgetClosable);
    return dock;
}

} // namespace

MainWindow::MainWindow(QWidget *parent)
    : QMainWindow(parent), m_project(vl::Project::createDefault())
{
    resize(1500, 900);
    setAcceptDrops(true);
    setDockNestingEnabled(true);
    m_probe = new vl::MediaProbe(this);

    buildPanels();
    buildMenusAndToolbar();

    m_defaultState = saveState();
    QSettings settings;
    restoreGeometry(settings.value("window/geometry").toByteArray());
    if (!restoreState(settings.value("window/state").toByteArray())) {
        // First run: dock sizes only take once the window has its real size
        QTimer::singleShot(0, this, [this] {
            auto *timeline = findChild<QDockWidget *>("TimelineDock");
            resizeDocks({timeline}, {int(height() * 0.42)}, Qt::Vertical);
        });
    }

    statusBar()->showMessage(tr("Import files with Ctrl+I, or drop them on the window."));
    setProject(m_project, {});
}

/* Layout --------------------------------------------------------------- */

void MainWindow::buildPanels()
{
    setCentralWidget(new ViewerPlaceholder(&m_project, this));

    m_files = new vl::FilesPanel(this);
    auto *filesDock = makeDock(tr("Files"), "FilesDock", m_files, this);
    addDockWidget(Qt::LeftDockWidgetArea, filesDock);

    m_inspector = new vl::Inspector(this);
    auto *inspectorDock = makeDock(tr("Inspector"), "InspectorDock", m_inspector, this);
    addDockWidget(Qt::RightDockWidgetArea, inspectorDock);

    m_timeline = new vl::TimelineView(this);
    m_timeline->setProject(&m_project);
    auto *timelineDock = makeDock(tr("Timeline"), "TimelineDock", m_timeline, this);
    addDockWidget(Qt::BottomDockWidgetArea, timelineDock);

    // The timeline spans the full width under everything, as in video editors
    setCorner(Qt::BottomLeftCorner, Qt::BottomDockWidgetArea);
    setCorner(Qt::BottomRightCorner, Qt::BottomDockWidgetArea);
    resizeDocks({filesDock, inspectorDock}, {360, 300}, Qt::Horizontal);

    connect(m_files, &vl::FilesPanel::importRequested, this, &MainWindow::chooseFilesToImport);
    connect(m_files, &vl::FilesPanel::filesDropped, this, &MainWindow::importFiles);
    connect(m_files, &vl::FilesPanel::addToTimelineRequested, this, &MainWindow::addToTimeline);
    connect(m_files, &vl::FilesPanel::removeRequested, this, &MainWindow::removeFile);
    connect(m_files, &vl::FilesPanel::assetSelected, this,
            [this](const QString &assetId, const QString &trackKey) {
                m_timeline->setSelectedLayer({});
                m_inspector->showAsset(m_project, assetId, trackKey);
            });

    connect(m_timeline, &vl::TimelineView::layerSelected, this, [this](const QString &layerId) {
        if (layerId.isEmpty()) {
            m_inspector->showNothing();
            return;
        }
        m_inspector->showLayer(m_project, layerId);
        for (const vl::Layer &l : m_project.layers)
            if (l.id == layerId)
                m_files->selectAsset(l.hasEmbeddedSource() ? l.embeddedAssetId
                                     : l.type == vl::LayerType::Caption ? l.subtitleAssetId
                                                                        : l.assetId);
    });
    connect(m_timeline, &vl::TimelineView::assetDropped, this, &MainWindow::addToTimeline);
    connect(m_timeline, &vl::TimelineView::filesDropped, this, &MainWindow::importFiles);
}

void MainWindow::buildMenusAndToolbar()
{
    QStyle *st = style();
    auto *newAct = new QAction(st->standardIcon(QStyle::SP_FileIcon), tr("&New Project"), this);
    newAct->setShortcut(QKeySequence::New);
    connect(newAct, &QAction::triggered, this, &MainWindow::newProject);
    auto *openAct = new QAction(st->standardIcon(QStyle::SP_DialogOpenButton), tr("&Open Project…"), this);
    openAct->setShortcut(QKeySequence::Open);
    connect(openAct, &QAction::triggered, this, &MainWindow::openProject);
    auto *saveAct = new QAction(st->standardIcon(QStyle::SP_DialogSaveButton), tr("&Save Project"), this);
    saveAct->setShortcut(QKeySequence::Save);
    connect(saveAct, &QAction::triggered, this, &MainWindow::save);
    auto *saveAsAct = new QAction(tr("Save Project &As…"), this);
    saveAsAct->setShortcut(QKeySequence::SaveAs);
    connect(saveAsAct, &QAction::triggered, this, &MainWindow::saveAs);
    auto *importAct = new QAction(st->standardIcon(QStyle::SP_FileDialogNewFolder), tr("&Import Files…"), this);
    importAct->setShortcut(QKeySequence(Qt::CTRL | Qt::Key_I));
    connect(importAct, &QAction::triggered, this, &MainWindow::chooseFilesToImport);

    QMenu *fileMenu = menuBar()->addMenu(tr("&File"));
    fileMenu->addAction(newAct);
    fileMenu->addAction(openAct);
    m_recentMenu = fileMenu->addMenu(tr("Open &Recent"));
    fileMenu->addSeparator();
    fileMenu->addAction(saveAct);
    fileMenu->addAction(saveAsAct);
    fileMenu->addSeparator();
    fileMenu->addAction(importAct);
    fileMenu->addSeparator();
    fileMenu->addAction(tr("E&xit"), QKeySequence::Quit, this, &QWidget::close);
    updateRecentMenu();

    QMenu *viewMenu = menuBar()->addMenu(tr("&View"));
    viewMenu->addAction(tr("Zoom &In"), QKeySequence(Qt::CTRL | Qt::Key_Equal), m_timeline,
                        &vl::TimelineView::zoomIn);
    viewMenu->addAction(tr("Zoom &Out"), QKeySequence(Qt::CTRL | Qt::Key_Minus), m_timeline,
                        &vl::TimelineView::zoomOut);
    viewMenu->addAction(tr("&Fit Timeline"), QKeySequence(Qt::CTRL | Qt::Key_0), m_timeline,
                        &vl::TimelineView::zoomToFit);
    viewMenu->addSeparator();
    m_panelsMenu = viewMenu->addMenu(tr("&Panels"));
    for (QDockWidget *dock : findChildren<QDockWidget *>())
        m_panelsMenu->addAction(dock->toggleViewAction());
    viewMenu->addAction(tr("&Reset Layout"), this, &MainWindow::resetLayout);

    QMenu *helpMenu = menuBar()->addMenu(tr("&Help"));
    helpMenu->addAction(tr("&About VidaLoom"), this, &MainWindow::showAbout);

    QToolBar *bar = addToolBar(tr("Main"));
    bar->setObjectName("MainToolbar");
    bar->setMovable(false);
    bar->setToolButtonStyle(Qt::ToolButtonTextBesideIcon);
    bar->setIconSize(QSize(16, 16));
    bar->addAction(newAct);
    bar->addAction(openAct);
    bar->addAction(saveAct);
    bar->addAction(saveAsAct);
    bar->addSeparator();
    bar->addAction(importAct);
}

void MainWindow::resetLayout()
{
    for (QDockWidget *dock : findChildren<QDockWidget *>())
        dock->setFloating(false);
    restoreState(m_defaultState);
}

/* Project state -------------------------------------------------------- */

void MainWindow::setProject(const vl::Project &project, const QString &path)
{
    m_project = project;
    m_projectPath = path;
    m_modified = false;
    m_files->setProject(m_project);
    m_timeline->setProject(&m_project);
    m_inspector->showNothing();
    centralWidget()->update();
    updateTitle();
}

void MainWindow::projectChanged()
{
    m_modified = true;
    m_files->setProject(m_project);
    m_timeline->refresh();
    const QString selected = m_timeline->selectedLayer();
    bool stillThere = false;
    for (const vl::Layer &l : m_project.layers)
        stillThere |= l.id == selected;
    if (stillThere)
        m_inspector->showLayer(m_project, selected);
    else if (!selected.isEmpty()) {
        m_timeline->setSelectedLayer({});
        m_inspector->showNothing();
    }
    updateTitle();
}

void MainWindow::updateTitle()
{
    const QString name = m_projectPath.isEmpty() ? m_project.name
                                                 : QFileInfo(m_projectPath).completeBaseName();
    setWindowTitle(QStringLiteral("%1%2 — VidaLoom").arg(name, m_modified ? "*" : ""));
}

bool MainWindow::maybeSave()
{
    if (!m_modified)
        return true;
    const auto answer = QMessageBox::warning(
        this, tr("Unsaved changes"), tr("Save the changes to \"%1\"?").arg(m_project.name),
        QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel);
    if (answer == QMessageBox::Save)
        return save();
    return answer == QMessageBox::Discard;
}

void MainWindow::newProject()
{
    if (m_importing || !maybeSave())
        return;
    setProject(vl::Project::createDefault(), {});
    statusBar()->showMessage(tr("New project."), 3000);
}

void MainWindow::openProject()
{
    if (m_importing || !maybeSave())
        return;
    const QString path = QFileDialog::getOpenFileName(this, tr("Open Project"),
                                                      lastDir("dirs/project"),
                                                      vl::projectFileFilter());
    if (!path.isEmpty())
        openProjectFile(path);
}

bool MainWindow::openProjectFile(const QString &path)
{
    try {
        setProject(vl::loadProjectFile(path), path);
    } catch (const std::exception &e) {
        QMessageBox::critical(this, tr("Open Project"), QString::fromUtf8(e.what()));
        return false;
    }
    rememberDir("dirs/project", path);
    addRecent(path);
    int missing = 0;
    for (const vl::Asset &a : m_project.assets)
        missing += a.path.isEmpty() || !QFileInfo::exists(a.path);
    statusBar()->showMessage(missing == 0 ? tr("Opened %1.").arg(QFileInfo(path).fileName())
                                          : tr("Opened %1: %n file(s) not found.", nullptr, missing)
                                                .arg(QFileInfo(path).fileName()));
    return true;
}

bool MainWindow::save()
{
    return m_projectPath.isEmpty() ? saveAs() : saveTo(m_projectPath);
}

bool MainWindow::saveAs()
{
    const QString suggested = m_projectPath.isEmpty()
                                  ? QDir(lastDir("dirs/project")).filePath(m_project.name + ".vidaloom")
                                  : m_projectPath;
    QString path = QFileDialog::getSaveFileName(this, tr("Save Project As"), suggested,
                                                vl::projectFileFilter());
    if (path.isEmpty())
        return false;
    if (QFileInfo(path).suffix().isEmpty())
        path += QStringLiteral(".vidaloom");
    return saveTo(path);
}

bool MainWindow::saveTo(const QString &path)
{
    try {
        vl::saveProjectFile(m_project, path);
    } catch (const std::exception &e) {
        QMessageBox::critical(this, tr("Save Project"), QString::fromUtf8(e.what()));
        return false;
    }
    rememberDir("dirs/project", path);
    addRecent(path);
    m_projectPath = path;
    m_modified = false;
    updateTitle();
    statusBar()->showMessage(tr("Saved %1.").arg(QDir::toNativeSeparators(path)), 4000);
    return true;
}

void MainWindow::addRecent(const QString &path)
{
    QSettings settings;
    QStringList recent = settings.value("recentProjects").toStringList();
    const QString abs = QFileInfo(path).absoluteFilePath();
    recent.removeAll(abs);
    recent.prepend(abs);
    while (recent.size() > kMaxRecent)
        recent.removeLast();
    settings.setValue("recentProjects", recent);
    updateRecentMenu();
}

void MainWindow::updateRecentMenu()
{
    m_recentMenu->clear();
    const QStringList recent = QSettings().value("recentProjects").toStringList();
    for (const QString &path : recent) {
        QAction *a = m_recentMenu->addAction(QDir::toNativeSeparators(path), this, [this, path] {
            if (!m_importing && maybeSave())
                openProjectFile(path);
        });
        a->setEnabled(QFileInfo::exists(path));
    }
    if (recent.isEmpty()) {
        m_recentMenu->addAction(tr("(none)"))->setEnabled(false);
        return;
    }
    m_recentMenu->addSeparator();
    m_recentMenu->addAction(tr("Clear List"), this, [this] {
        QSettings().remove("recentProjects");
        updateRecentMenu();
    });
}

/* Files and tracks ----------------------------------------------------- */

void MainWindow::addToTimeline(const QString &assetId, const QString &trackKey)
{
    const QString id = trackKey.isEmpty() ? vl::addTrackForAsset(m_project, assetId)
                                          : vl::addTrackForStream(m_project, assetId, trackKey);
    if (id.isEmpty())
        return;
    projectChanged();
    m_timeline->setSelectedLayer(id);
    m_inspector->showLayer(m_project, id);
    statusBar()->showMessage(tr("Added a track."), 3000);
}

void MainWindow::removeFile(const QString &assetId)
{
    const vl::Asset *asset = m_project.findAsset(assetId);
    if (!asset)
        return;
    int tracks = 0;
    for (const vl::Layer &l : m_project.layers)
        tracks += l.assetId == assetId || l.subtitleAssetId == assetId || l.embeddedAssetId == assetId;
    if (tracks > 0
        && QMessageBox::question(this, tr("Remove File"),
                                 tr("Remove \"%1\" and its %n track(s) from the project?\n"
                                    "The file itself is not deleted.",
                                    nullptr, tracks)
                                     .arg(asset->name))
               != QMessageBox::Yes)
        return;
    vl::removeAsset(m_project, assetId);
    m_inspector->showNothing();
    projectChanged();
}

void MainWindow::chooseFilesToImport()
{
    const QStringList paths = QFileDialog::getOpenFileNames(
        this, tr("Import Files"), lastDir("dirs/import"),
        tr("Media and subtitles (*.mp4 *.mkv *.mov *.webm *.avi *.m4v *.ts *.mts *.m2ts *.wmv "
           "*.flv *.mp3 *.wav *.flac *.m4a *.aac *.ogg *.opus *.wma *.ac3 *.eac3 *.dts *.mka "
           "*.srt *.vtt *.ass *.ssa *.lrc *.sub);;All files (*)"));
    if (!paths.isEmpty()) {
        rememberDir("dirs/import", paths.first());
        importFiles(paths);
    }
}

void MainWindow::importFiles(const QStringList &paths)
{
    m_importQueue += paths;
    m_importTotal += paths.size();
    if (!m_importing)
        importNext();
}

void MainWindow::importNext()
{
    if (m_importQueue.isEmpty()) {
        m_importing = false;
        const int done = m_importTotal - m_importErrors.size();
        m_importTotal = 0;
        statusBar()->showMessage(tr("Imported %n file(s).", nullptr, done), 5000);
        if (!m_importErrors.isEmpty()) {
            QMessageBox::warning(this, tr("Import"),
                                 tr("Some files could not be imported:\n\n%1")
                                     .arg(m_importErrors.join(QStringLiteral("\n"))));
            m_importErrors.clear();
        }
        return;
    }

    m_importing = true;
    const QString path = m_importQueue.takeFirst();
    const int index = m_importTotal - m_importQueue.size();
    statusBar()->showMessage(
        tr("Reading %1 (%2 of %3)…").arg(QFileInfo(path).fileName()).arg(index).arg(m_importTotal));

    m_probe->probe(path, [this](const vl::Asset &asset, const QString &error) {
        if (error.isEmpty()) {
            vl::addImportedAsset(m_project, asset);
            projectChanged();
        } else {
            m_importErrors << error;
        }
        importNext();
    });
}

void MainWindow::dragEnterEvent(QDragEnterEvent *event)
{
    if (event->mimeData()->hasUrls())
        event->acceptProposedAction();
}

void MainWindow::dropEvent(QDropEvent *event)
{
    QStringList files, projects;
    for (const QUrl &url : event->mimeData()->urls()) {
        if (!url.isLocalFile())
            continue;
        const QString path = url.toLocalFile();
        (QFileInfo(path).suffix().toLower() == u"vidaloom" ? projects : files) << path;
    }
    event->acceptProposedAction();
    if (!projects.isEmpty()) {
        if (!m_importing && maybeSave())
            openProjectFile(projects.first());
        return;
    }
    if (!files.isEmpty())
        importFiles(files);
}

/* Window --------------------------------------------------------------- */

void MainWindow::closeEvent(QCloseEvent *event)
{
    if (!maybeSave()) {
        event->ignore();
        return;
    }
    QSettings settings;
    settings.setValue("window/geometry", saveGeometry());
    settings.setValue("window/state", saveState());
    event->accept();
}

void MainWindow::showAbout()
{
    QMessageBox::about(
        this, tr("About VidaLoom"),
        tr("<b>VidaLoom %1</b><br>Local video track editor<br><br>"
           "Qt %2 · libmpv API %3<br>FFprobe: %4<br>GPL-3.0-or-later")
            .arg(QApplication::applicationVersion(), QString::fromLatin1(qVersion()),
                 mpvApiVersion(),
                 QDir::toNativeSeparators(vl::findFfTool(QStringLiteral("ffprobe"))).toHtmlEscaped()));
}
