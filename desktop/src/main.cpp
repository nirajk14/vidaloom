// VidaLoom desktop: entry point.
#include <QApplication>
#include <QCommandLineParser>
#include <QFileInfo>
#include <QTimer>

#include <cstdio>

#include "MainWindow.h"
#include "media/MediaProbe.h"
#include "model/ProjectEdit.h"
#include "model/ProjectFile.h"
#include "ui/Theme.h"

namespace {

bool isProjectFile(const QString &path)
{
    const QString ext = QFileInfo(path).suffix().toLower();
    return ext == u"vidaloom" || ext == u"json";
}

// Imports files into a new project (or the given project) and saves it, without a window.
int importAndSave(const QStringList &inputs, const QString &out)
{
    try {
        vl::Project project = vl::Project::createDefault();
        for (const QString &path : inputs) {
            if (isProjectFile(path)) {
                project = vl::loadProjectFile(path);
                continue;
            }
            vl::addImportedAsset(project, vl::MediaProbe::probeNow(path));
        }
        vl::saveProjectFile(project, out);
        std::printf("Saved %s: %lld file(s), %lld track(s)\n", qPrintable(out),
                    static_cast<long long>(project.assets.size()),
                    static_cast<long long>(project.layers.size()));
        return 0;
    } catch (const std::exception &e) {
        std::fprintf(stderr, "Error: %s\n", e.what());
        return 1;
    }
}

} // namespace

int main(int argc, char *argv[])
{
    QApplication app(argc, argv);
    QApplication::setOrganizationName("VidaLoom");
    QApplication::setApplicationName("VidaLoom");
    QApplication::setApplicationVersion(VIDALOOM_VERSION);

    QCommandLineParser parser;
    parser.setApplicationDescription("VidaLoom: local video track editor");
    parser.addHelpOption();
    parser.addVersionOption();
    const QCommandLineOption smokeTest(
        "smoke-test", "Open the main window, then quit at once (build check).");
    parser.addOption(smokeTest);
    const QCommandLineOption saveProject(
        "save-project",
        "Import the given files (after an optional project file) and save the project to "
        "<file>, without opening a window.",
        "file");
    parser.addOption(saveProject);
    parser.addPositionalArgument("files", "A project file to open, or media files to import.",
                                 "[files...]");
    parser.process(app);

    const QStringList inputs = parser.positionalArguments();
    if (parser.isSet(saveProject))
        return importAndSave(inputs, parser.value(saveProject));

    vl::theme::apply(app);
    MainWindow window;
    window.show();

    QStringList media;
    for (const QString &path : inputs) {
        if (isProjectFile(path))
            window.openProjectFile(path);
        else
            media << path;
    }
    if (!media.isEmpty())
        window.importFiles(media);

    if (parser.isSet(smokeTest))
        QTimer::singleShot(0, &app, &QApplication::quit);

    return QApplication::exec();
}
