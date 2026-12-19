#include "ProjectFile.h"

#include <QCoreApplication>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QSaveFile>

#include <stdexcept>

namespace vl {

namespace {

[[noreturn]] void fail(const QString &msg)
{
    throw std::runtime_error(msg.toStdString());
}

} // namespace

QString projectFileFilter()
{
    return QCoreApplication::translate("vl", "VidaLoom project (*.vidaloom *.json)");
}

Project loadProjectFile(const QString &path)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly))
        fail(QStringLiteral("Can't open \"%1\": %2").arg(QFileInfo(path).fileName(), file.errorString()));
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll(), &err);
    if (!doc.isObject())
        fail(QStringLiteral("\"%1\" is not valid JSON: %2")
                 .arg(QFileInfo(path).fileName(), err.errorString()));
    return Project::fromJson(doc.object());
}

void saveProjectFile(const Project &project, const QString &path)
{
    QSaveFile file(path);
    if (!file.open(QIODevice::WriteOnly))
        fail(QStringLiteral("Can't write \"%1\": %2").arg(QFileInfo(path).fileName(), file.errorString()));
    file.write(QJsonDocument(project.toJson()).toJson(QJsonDocument::Indented));
    if (!file.commit())
        fail(QStringLiteral("Can't save \"%1\": %2").arg(QFileInfo(path).fileName(), file.errorString()));
}

} // namespace vl
