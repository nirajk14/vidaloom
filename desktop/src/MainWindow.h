#pragma once

#include <QMainWindow>

// Top-level editor window. For now an empty shell; the player and timeline come in
// later desktop milestones (D3, D4).
class MainWindow : public QMainWindow
{
    Q_OBJECT

public:
    explicit MainWindow(QWidget *parent = nullptr);

private:
    void showAbout();
};
