#include "MainWindow.h"

#include "media/MediaProbe.h"
#include "model/ProjectEdit.h"
#include "model/ProjectFile.h"
#include "ui/TrackList.h"

#include <QApplication>
#include <QCloseEvent>
#include <QDir>
#include <QFileDialog>
#include <QFileInfo>
#include <QMenuBar>
#include <QMessageBox>
#include <QMimeData>
#include <QSettings>
#include <QStatusBar>

#include <mpv/client.h>

namespace {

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

} // namespace

MainWindow::MainWindow(QWidget *parent)
    : QMainWindow(parent), m_project(vl::Project::createDefault())
{
    resize(1280, 800);
    setAcceptDrops(true);

    m_tracks = new vl::TrackList(this);
    setCentralWidget(m_tracks);
    m_probe = new vl::MediaProbe(this);

    QMenu *fileMenu = menuBar()->addMenu(tr("&File"));
    fileMenu->addAction(tr("&New Project"), QKeySequence::New, this, &MainWindow::newProject);
    fileMenu->addAction(tr("&Open Project…"), QKeySequence::Open, this, &MainWindow::openProject);
    fileMenu->addAction(tr("&Save Project"), QKeySequence::Save, this, &MainWindow::save);
    fileMenu->addAction(tr("Save Project &As…"), QKeySequence::SaveAs, this, &MainWindow::saveAs);
    fileMenu->addSeparator();
    fileMenu->addAction(tr("&Import Files…"), QKeySequence(Qt::CTRL | Qt::Key_I), this,
                        &MainWindow::chooseFilesToImport);
    fileMenu->addSeparator();
    fileMenu->addAction(tr("E&xit"), QKeySequence::Quit, this, &QWidget::close);

    QMenu *helpMenu = menuBar()->addMenu(tr("&Help"));
    helpMenu->addAction(tr("&About VidaLoom"), this, &MainWindow::showAbout);

    statusBar()->showMessage(tr("Import files with Ctrl+I, or drop them on the window."));
    setProject(m_project, {});
}

/* Project state -------------------------------------------------------- */

void MainWindow::setProject(const vl::Project &project, const QString &path)
{
    m_project = project;
    m_projectPath = path;
    m_modified = false;
    m_tracks->setProject(m_project);
    updateTitle();
}

void MainWindow::projectChanged()
{
    m_modified = true;
    m_tracks->setProject(m_project);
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
    QString path = QFileDialog::getSaveFileName(this, tr("Save Project"), suggested,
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
    m_projectPath = path;
    m_modified = false;
    updateTitle();
    statusBar()->showMessage(tr("Saved %1.").arg(QFileInfo(path).fileName()), 3000);
    return true;
}

/* Import --------------------------------------------------------------- */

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
        if (!m_importErrors.isEmpty()) {
            statusBar()->showMessage(tr("Imported %n file(s).", nullptr, done), 5000);
            QMessageBox::warning(this, tr("Import"),
                                 tr("Some files could not be imported:\n\n%1")
                                     .arg(m_importErrors.join(QStringLiteral("\n"))));
            m_importErrors.clear();
        } else {
            statusBar()->showMessage(tr("Imported %n file(s).", nullptr, done), 5000);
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
    if (maybeSave())
        event->accept();
    else
        event->ignore();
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
