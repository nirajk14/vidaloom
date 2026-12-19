#pragma once

// Display formatting shared by the panels.

#include <QLocale>
#include <QString>

#include <cmath>

namespace vl::fmt {

/** 83.5 -> "01:23.500", 3725 -> "1:02:05.000". */
inline QString time(double seconds, bool millis = true)
{
    const qint64 ms = std::llround(std::max(0.0, seconds) * 1000);
    const qint64 h = ms / 3600000, m = ms / 60000 % 60, s = ms / 1000 % 60, rest = ms % 1000;
    QString out = QStringLiteral("%1:%2").arg(m, 2, 10, QLatin1Char('0')).arg(s, 2, 10, QLatin1Char('0'));
    if (millis)
        out += QStringLiteral(".%1").arg(rest, 3, 10, QLatin1Char('0'));
    return h > 0 ? QStringLiteral("%1:%2").arg(h).arg(out) : out;
}

/** "+1.250 s", "-0.040 s", "0". */
inline QString offset(double seconds)
{
    if (std::abs(seconds) < 0.0005)
        return QStringLiteral("0");
    return QStringLiteral("%1%2 s").arg(seconds > 0 ? "+" : "").arg(seconds, 0, 'f', 3);
}

inline QString size(qint64 bytes)
{
    return QLocale().formattedDataSize(bytes, 1, QLocale::DataSizeTraditionalFormat);
}

} // namespace vl::fmt
