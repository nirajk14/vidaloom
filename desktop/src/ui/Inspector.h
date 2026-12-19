#pragma once

#include "model/Project.h"

#include <QScrollArea>

class QFormLayout;
class QLabel;

namespace vl {

/** Details of the selected track or file. Read-only for now (editing comes with D4). */
class Inspector : public QScrollArea
{
    Q_OBJECT

public:
    explicit Inspector(QWidget *parent = nullptr);

    void showNothing();
    void showLayer(const Project &project, const QString &layerId);
    void showAsset(const Project &project, const QString &assetId, const QString &trackKey);

private:
    void begin(const QString &title, const QString &subtitle, const QColor &color);
    void addRow(const QString &key, const QString &value, bool dim = false);
    void addHeading(const QString &text);

    QWidget *m_body = nullptr;
    QFormLayout *m_form = nullptr;
    QLabel *m_title = nullptr;
    QLabel *m_subtitle = nullptr;
    QWidget *m_swatch = nullptr;
};

} // namespace vl
