# VidaLoom desktop app (Qt 6 + libmpv). Built alongside the web app in ../web.
cmake_minimum_required(VERSION 3.21)

project(VidaLoomDesktop VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

find_package(Qt6 6.5 REQUIRED COMPONENTS Widgets)
# libmpv: only its own header and library are needed (pkg-config would also pull in
# every dependency's include path, some of which MSYS2 writes in a form CMake rejects)
find_path(MPV_INCLUDE_DIR mpv/client.h REQUIRED)
find_library(MPV_LIBRARY NAMES mpv libmpv REQUIRED)
add_library(mpv::mpv UNKNOWN IMPORTED)
set_target_properties(mpv::mpv PROPERTIES
    IMPORTED_LOCATION "${MPV_LIBRARY}"
    INTERFACE_INCLUDE_DIRECTORIES "${MPV_INCLUDE_DIR}"
)

qt_standard_project_setup()

qt_add_executable(vidaloom
    src/main.cpp
    src/MainWindow.cpp
    src/MainWindow.h
    src/media/MediaProbe.cpp
    src/media/MediaProbe.h
    src/model/Project.cpp
    src/model/Project.h
    src/model/ProjectEdit.cpp
    src/model/ProjectEdit.h
    src/model/ProjectFile.cpp
    src/model/ProjectFile.h
    src/ui/FilesPanel.cpp
    src/ui/FilesPanel.h
    src/ui/Format.h
    src/ui/Inspector.cpp
    src/ui/Inspector.h
    src/ui/Theme.cpp
    src/ui/Theme.h
    src/ui/TimelineView.cpp
    src/ui/TimelineView.h
)

target_include_directories(vidaloom PRIVATE src)

target_compile_definitions(vidaloom PRIVATE
    VIDALOOM_VERSION="${PROJECT_VERSION}"
)

if(MSVC)
    target_compile_options(vidaloom PRIVATE /W4)
else()
    target_compile_options(vidaloom PRIVATE -Wall -Wextra -Wpedantic)
endif()

target_link_libraries(vidaloom PRIVATE Qt6::Widgets mpv::mpv)

set_target_properties(vidaloom PROPERTIES
    WIN32_EXECUTABLE ON
    OUTPUT_NAME "VidaLoom"
)
