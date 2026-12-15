// VidaLoom desktop: entry point.
#include <QApplication>
#include <QCommandLineParser>
#include <QTimer>

#include "MainWindow.h"

int main(int argc, char *argv[])
{
    QApplication app(argc, argv);
    QApplication::setApplicationName("VidaLoom");
    QApplication::setApplicationVersion(VIDALOOM_VERSION);

    QCommandLineParser parser;
    parser.setApplicationDescription("VidaLoom: local video track editor");
    parser.addHelpOption();
    parser.addVersionOption();
    const QCommandLineOption smokeTest(
        "smoke-test", "Open the main window, then quit at once (build check).");
    parser.addOption(smokeTest);
    parser.process(app);

    MainWindow window;
    window.show();

    if (parser.isSet(smokeTest))
        QTimer::singleShot(0, &app, &QApplication::quit);

    return QApplication::exec();
}
