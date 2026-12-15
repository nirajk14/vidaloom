#include "MainWindow.h"

#include <QApplication>
#include <QLabel>
#include <QMenuBar>
#include <QMessageBox>
#include <QStatusBar>

#include <mpv/client.h>

namespace {

// libmpv's client API version as "major.minor".
QString mpvApiVersion()
{
    const unsigned long v = mpv_client_api_version();
    return QStringLiteral("%1.%2").arg(v >> 16).arg(v & 0xffff);
}

} // namespace

MainWindow::MainWindow(QWidget *parent) : QMainWindow(parent)
{
    setWindowTitle("VidaLoom");
    resize(1280, 800);

    auto *placeholder = new QLabel(
        tr("VidaLoom desktop\n\nOpening files, the player and the timeline come next."),
        this);
    placeholder->setAlignment(Qt::AlignCenter);
    setCentralWidget(placeholder);

    QMenu *fileMenu = menuBar()->addMenu(tr("&File"));
    fileMenu->addAction(tr("E&xit"), QKeySequence::Quit, this, &QWidget::close);

    QMenu *helpMenu = menuBar()->addMenu(tr("&Help"));
    helpMenu->addAction(tr("&About VidaLoom"), this, &MainWindow::showAbout);

    statusBar()->showMessage(
        tr("Qt %1 · libmpv API %2").arg(QString::fromLatin1(qVersion()), mpvApiVersion()));
}

void MainWindow::showAbout()
{
    QMessageBox::about(
        this, tr("About VidaLoom"),
        tr("<b>VidaLoom %1</b><br>Local video track editor<br><br>"
           "Qt %2 · libmpv API %3<br>GPL-3.0-or-later")
            .arg(QApplication::applicationVersion(), QString::fromLatin1(qVersion()),
                 mpvApiVersion()));
}
