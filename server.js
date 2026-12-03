const express = require("express");
const nodemailer = require("nodemailer");
const PDFDocument = require("pdfkit");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const INTERNAL_EMAIL = "test-raport@example.com";

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

/* =====================================================
   POMOCNICZE
===================================================== */

function clean(value) {
    if (value === null || value === undefined) return "";
    if (Array.isArray(value)) return value.map(clean).join(", ");
    if (typeof value === "object") return JSON.stringify(value);
    return String(value).trim();
}

function escapeHtml(value) {
    return clean(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function emailLayout({ title, subtitle, content, footer }) {
    return `
    <!DOCTYPE html>
    <html lang="pl">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background:#F3F6FA;font-family:Arial,Helvetica,sans-serif;color:#1F2937;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
            style="background:#F3F6FA;padding:35px 12px;">
            <tr>
                <td align="center">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                        style="max-width:620px;background:#FFFFFF;border-radius:12px;overflow:hidden;">
                        <tr>
                            <td style="background:#0B1F3A;padding:30px 35px;">
                                <div style="font-size:25px;font-weight:800;color:#FFFFFF;letter-spacing:-0.5px;">
                                    Energia50001.pl
                                </div>
                                <div style="font-size:11px;color:#BBF7D0;letter-spacing:2px;margin-top:8px;">
                                    ANALIZA ENERGETYCZNA PRZEDSIĘBIORSTW
                                </div>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding:35px;">
                                <div style="font-size:11px;font-weight:700;color:#16A34A;letter-spacing:1.5px;margin-bottom:12px;">
                                    ${subtitle}
                                </div>
                                <h1 style="font-size:24px;line-height:1.35;color:#0B1F3A;margin:0 0 22px;">
                                    ${title}
                                </h1>
                                ${content}
                            </td>
                        </tr>
                        <tr>
                            <td style="background:#F8FAFC;border-top:1px solid #E5E7EB;padding:25px 35px;">
                                <div style="font-size:13px;color:#475569;line-height:1.7;">
                                    ${footer}
                                </div>
                                <div style="font-size:11px;color:#94A3B8;margin-top:18px;">
                                    Energia50001.pl | Wstępna analiza energetyczna
                                </div>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    </body>
    </html>
    `;
}

function emailDataTable(rows) {
    return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
        style="border-collapse:collapse;margin:12px 0 25px;">
        ${rows.map(([label, value]) => `
            <tr>
                <td style="padding:11px 10px;border-bottom:1px solid #E5E7EB;width:40%;font-size:13px;color:#64748B;vertical-align:top;">
                    ${escapeHtml(label)}
                </td>
                <td style="padding:11px 10px;border-bottom:1px solid #E5E7EB;font-size:13px;color:#0B1F3A;font-weight:600;vertical-align:top;white-space:pre-wrap;word-break:break-word;">
                    ${escapeHtml(value || "Nie podano")}
                </td>
            </tr>
        `).join("")}
    </table>
    `;
}

function emailSection(title, rows) {
    return `
        <h2 style="font-size:16px;color:#0B1F3A;margin:28px 0 8px;padding-bottom:10px;border-bottom:2px solid #22C55E;">
            ${escapeHtml(title)}
        </h2>
        ${emailDataTable(rows)}
    `;
}

/* =====================================================
   WYGLĄD PDF
===================================================== */

const PDF_COLORS = {
    navy: "#0B1F3A",
    navy2: "#102A4C",
    green: "#22C55E",
    greenDark: "#15803D",
    white: "#FFFFFF",
    ink: "#172B45",
    muted: "#AAB8C9",
    light: "#F1F5F9",
    line: "#DCE4ED",
    paleGreen: "#E8F7EE"
};

const PDF_LAYOUT = {
    left: 50,
    right: 545,
    width: 495,
    top: 62,
    bottom: 765,
    footerY: 800
};

/* =====================================================
   PODSTAWOWE FUNKCJE PDF
===================================================== */

function pdfText(doc, value, x, y, width, options = {}) {
    doc.font(options.font || "DejaVu")
        .fontSize(options.size || 9)
        .fillColor(options.color || PDF_COLORS.ink)
        .text(clean(value) || "—", x, y, {
            width,
            lineGap: options.lineGap === undefined ? 1.5 : options.lineGap,
            align: options.align || "left",
            characterSpacing: options.characterSpacing || 0
        });

    return doc.y;
}

function formatPdfNumber(value) {
    if (value === null || value === undefined || value === "") {
        return "—";
    }

    const number = Number(
        String(value).replace(/\s/g, "").replace(",", ".")
    );

    if (!Number.isFinite(number)) {
        return clean(value);
    }

    return number.toLocaleString("pl-PL", {
        minimumFractionDigits: 3,
        maximumFractionDigits: 3
    });
}

/*
 * Dodaje stronę tylko wtedy, gdy kolejny element
 * nie zmieści się w dostępnej przestrzeni.
 */
function addContentPage(doc) {
    doc.addPage();
    return PDF_LAYOUT.top;
}

function ensureSpace(doc, y, requiredHeight, minimumNext = 0) {
    const availableBottom = PDF_LAYOUT.bottom;

    if (y + requiredHeight + minimumNext > availableBottom) {
        return addContentPage(doc);
    }

    return y;
}

/*
 * Dzieli tekst na linie z uwzględnieniem szerokości kolumny.
 * Dzięki temu nawet bardzo długie odpowiedzi mogą przechodzić
 * na kolejne strony bez ucinania.
 */
function wrapPdfText(doc, value, width, fontSize) {
    doc.font("DejaVu").fontSize(fontSize);

    const text = clean(value) || "Nie podano";
    const paragraphs = text.split(/\r?\n/);
    const lines = [];

    paragraphs.forEach(paragraph => {
        const words = paragraph.split(/\s+/).filter(Boolean);

        if (!words.length) {
            lines.push("");
            return;
        }

        let line = "";

        words.forEach(word => {
            const candidate = line ? `${line} ${word}` : word;

            if (doc.widthOfString(candidate) <= width) {
                line = candidate;
                return;
            }

            if (line) {
                lines.push(line);
                line = "";
            }

            /*
             * Obsługa pojedynczych bardzo długich ciągów,
             * np. adresów lub tekstów bez spacji.
             */
            let remaining = word;

            while (
                remaining.length &&
                doc.widthOfString(remaining) > width
            ) {
                let cut = 1;

                while (
                    cut < remaining.length &&
                    doc.widthOfString(remaining.slice(0, cut + 1)) <= width
                ) {
                    cut++;
                }

                lines.push(remaining.slice(0, cut));
                remaining = remaining.slice(cut);
            }

            line = remaining;
        });

        if (line) lines.push(line);
    });

    return lines.length ? lines : ["Nie podano"];
}

/* =====================================================
   DYNAMICZNE SEKCJE I WIERSZE
===================================================== */

function pdfSection(doc, title, y, options = {}) {
    const x = options.x || PDF_LAYOUT.left;
    const width = options.width || PDF_LAYOUT.width;
    const size = options.size || 12;
    const headerHeight = options.headerHeight || 29;

    y = ensureSpace(doc, y, headerHeight, 25);

    doc.font("DejaVu")
        .fontSize(size)
        .fillColor(PDF_COLORS.navy)
        .text(title, x, y, {
            width,
            lineGap: 0
        });

    const lineY = y + (options.lineOffset || 22);

    doc.save()
        .moveTo(x, lineY)
        .lineTo(x + width, lineY)
        .lineWidth(2)
        .strokeColor(PDF_COLORS.green)
        .stroke()
        .restore();

    return lineY + 10;
}

/*
 * Wiersz jest dzielony na części, jeśli jego zawartość
 * jest dłuższa niż miejsce dostępne na jednej stronie.
 */
function pdfField(doc, label, value, y, index = 0, options = {}) {
    const x = options.x || PDF_LAYOUT.left;
    const width = options.width || PDF_LAYOUT.width;
    const labelWidth = options.labelWidth || 165;
    const valueWidth = width - labelWidth - 24;
    const fontSize = options.fontSize || 8;
    const lineGap = options.lineGap === undefined ? 0.8 : options.lineGap;
    const lineHeight = fontSize + lineGap + 2;
    const paddingTop = 4;
    const paddingBottom = 4;
    const minHeight = options.minHeight || 20;
    const rowGap = options.rowGap === undefined ? 1 : options.rowGap;

    const labelText = clean(label);
    const valueText = clean(value) || "Nie podano";

    const labelLines = wrapPdfText(
        doc,
        labelText,
        labelWidth - 14,
        fontSize
    );

    const valueLines = wrapPdfText(
        doc,
        valueText,
        valueWidth,
        fontSize
    );

    const maxLinesPerPage = Math.max(
        1,
        Math.floor(
            (PDF_LAYOUT.bottom - PDF_LAYOUT.top - 20) / lineHeight
        )
    );

    let valueIndex = 0;
    let firstPart = true;

    while (valueIndex < valueLines.length) {
        const remainingLines = valueLines.length - valueIndex;
        const linesOnPage = Math.min(remainingLines, maxLinesPerPage);

        const rowHeight = Math.max(
            minHeight,
            linesOnPage * lineHeight + paddingTop + paddingBottom
        );

        y = ensureSpace(doc, y, rowHeight, 0);

        if (firstPart && labelLines.length * lineHeight > rowHeight - 8) {
            // W razie bardzo długiej etykiety zwiększamy wysokość wiersza.
        }

        const actualHeight = Math.max(
            rowHeight,
            firstPart
                ? labelLines.length * lineHeight + paddingTop + paddingBottom
                : rowHeight
        );

        if (index % 2 === 0) {
            doc.save()
                .roundedRect(x, y, width, actualHeight, 4)
                .fill(PDF_COLORS.light)
                .restore();
        }

        const shownLabel = firstPart
            ? labelText
            : `${labelText} (ciąg dalszy)`;

        doc.font("DejaVu")
            .fontSize(fontSize)
            .fillColor("#718096")
            .text(
                shownLabel,
                x + 9,
                y + paddingTop,
                {
                    width: labelWidth - 14,
                    lineGap,
                    height: actualHeight - paddingTop
                }
            );

        const currentLines = valueLines.slice(
            valueIndex,
            valueIndex + linesOnPage
        );

        doc.font("DejaVu")
            .fontSize(fontSize)
            .fillColor(PDF_COLORS.ink)
            .text(
                currentLines.join("\n"),
                x + labelWidth,
                y + paddingTop,
                {
                    width: valueWidth,
                    lineGap,
                    height: actualHeight - paddingTop
                }
            );

        valueIndex += linesOnPage;
        y += actualHeight + rowGap;
        firstPart = false;

        if (valueIndex < valueLines.length) {
            y = addContentPage(doc);
        }
    }

    return y;
}

/* =====================================================
   KAFELKI PODSUMOWANIA
===================================================== */

function pdfMetricCard(doc, x, y, width, height, value, label, unit = "") {
    doc.save()
        .roundedRect(x, y, width, height, 8)
        .fill(PDF_COLORS.light)
        .restore();

    pdfText(doc, label.toUpperCase(), x + 12, y + 12, width - 24, {
        size: 7,
        color: "#718096",
        lineGap: 0
    });

    pdfText(doc, value, x + 12, y + 30, width - 24, {
        size: 18,
        color: PDF_COLORS.navy,
        lineGap: 0
    });

    if (unit) {
        pdfText(doc, unit, x + 12, y + height - 17, width - 24, {
            size: 7,
            color: "#718096",
            lineGap: 0
        });
    }
}

/* =====================================================
   WYKRES ZUŻYCIA ENERGII
===================================================== */

function pdfChart(doc, yearlyResults, x, y, width, height) {
    doc.save()
        .roundedRect(x, y, width, height, 9)
        .fill("#F7F9FC")
        .restore();

    pdfText(doc, "Trend zużycia energii", x + 16, y + 14, width - 32, {
        size: 12,
        color: PDF_COLORS.navy,
        lineGap: 0
    });

    pdfText(
        doc,
        "Porównanie rocznego zużycia energii",
        x + 16,
        y + 33,
        width - 32,
        {
            size: 7.5,
            color: "#718096",
            lineGap: 0
        }
    );

    const years = [2023, 2024, 2025];

    const rows = years.map(year => {
        const item = yearlyResults.find(
            entry => Number(entry.year) === year
        );

        let value = null;

        if (
            item &&
            item.gwh !== undefined &&
            item.gwh !== null &&
            item.gwh !== ""
        ) {
            const parsed = Number(
                String(item.gwh).replace(/\s/g, "").replace(",", ".")
            );

            if (Number.isFinite(parsed) && parsed >= 0) {
                value = parsed;
            }
        }

        return { year, value };
    });

    const available = rows.filter(row => row.value !== null);

    if (!available.length) {
        pdfText(
            doc,
            "Brak danych rocznych do przedstawienia na wykresie.",
            x + 18,
            y + 92,
            width - 36,
            {
                size: 8,
                color: "#718096",
                align: "center"
            }
        );
        return;
    }

    const plotLeft = x + 55;
    const plotRight = x + width - 20;
    const plotTop = y + 61;
    const plotBottom = y + height - 32;
    const plotHeight = plotBottom - plotTop;

    const maxValue = Math.max(...available.map(row => row.value), 0);
    const axisMax = maxValue > 0 ? maxValue * 1.18 : 1;

    for (let i = 0; i <= 3; i++) {
        const gy = plotBottom - (plotHeight / 3) * i;
        const val = axisMax * i / 3;

        doc.save()
            .moveTo(plotLeft, gy)
            .lineTo(plotRight, gy)
            .lineWidth(0.6)
            .strokeColor("#E1E7EF")
            .stroke()
            .restore();

        doc.font("DejaVu")
            .fontSize(6.5)
            .fillColor("#8997A8")
            .text(
                val.toLocaleString("pl-PL", {
                    maximumFractionDigits: 2
                }),
                x + 7,
                gy - 3.5,
                {
                    width: 40,
                    align: "right",
                    lineBreak: false
                }
            );
    }

    const slot = (plotRight - plotLeft) / 3;
    const barWidth = Math.min(42, slot * 0.38);

    rows.forEach((row, i) => {
        const center = plotLeft + slot * (i + 0.5);

        if (row.value !== null) {
            const barHeight = row.value === 0
                ? 1
                : Math.max(2, row.value / axisMax * plotHeight);

            const barY = plotBottom - barHeight;

            doc.save()
                .roundedRect(
                    center - barWidth / 2,
                    barY,
                    barWidth,
                    barHeight,
                    4
                )
                .fill("#203F8A")
                .restore();

            doc.font("DejaVu")
                .fontSize(7)
                .fillColor(PDF_COLORS.navy)
                .text(
                    row.value.toLocaleString("pl-PL", {
                        maximumFractionDigits: 3
                    }),
                    center - slot / 2,
                    Math.max(plotTop - 1, barY - 13),
                    {
                        width: slot,
                        align: "center",
                        lineBreak: false
                    }
                );
        } else {
            doc.font("DejaVu")
                .fontSize(6.5)
                .fillColor("#98A4B3")
                .text(
                    "brak danych",
                    center - slot / 2,
                    plotBottom - 12,
                    {
                        width: slot,
                        align: "center",
                        lineBreak: false
                    }
                );
        }

        doc.font("DejaVu")
            .fontSize(8)
            .fillColor("#718096")
            .text(
                String(row.year),
                center - slot / 2,
                plotBottom + 9,
                {
                    width: slot,
                    align: "center",
                    lineBreak: false
                }
            );
    });
}

/* =====================================================
   STOPKI — DODAWANE DOPIERO PO UTWORZENIU PDF
===================================================== */


function addPdfFooters(doc) {
    const range = doc.bufferedPageRange();
    const totalPages = range.count;

    for (
        let i = range.start;
        i < range.start + range.count;
        i++
    ) {
        doc.switchToPage(i);

        const y = doc.page.height - 42;

        /*
         * WAŻNE:
         * Stopka jest umieszczana poniżej standardowego
         * obszaru treści, dlatego tymczasowo wyłączamy
         * dolny margines PDFKit.
         *
         * Dzięki temu PDFKit nie utworzy dodatkowej
         * strony podczas rysowania stopki.
         */
        const originalBottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;

        try {
            doc.save()
                .moveTo(50, y - 9)
                .lineTo(545, y - 9)
                .lineWidth(0.7)
                .strokeColor(PDF_COLORS.line)
                .stroke()
                .restore();

            doc.font("DejaVu")
                .fontSize(6.5)
                .fillColor("#8190A3")
                .text(
                    "Energia50001.pl | Raport analizy energetycznej",
                    50,
                    y,
                    {
                        width: 365,
                        lineBreak: false
                    }
                );

            doc.font("DejaVu")
                .fontSize(6.5)
                .fillColor("#8190A3")
                .text(
                    `Strona ${i + 1} z ${totalPages}`,
                    430,
                    y,
                    {
                        width: 115,
                        align: "right",
                        lineBreak: false
                    }
                );

        } finally {
            // Przywracamy pierwotny margines strony.
            doc.page.margins.bottom = originalBottomMargin;
        }
    }
}



/* =====================================================
   GENEROWANIE PDF — UKŁAD DYNAMICZNY
===================================================== */

function createPDF(data, includeContact = false) {
    console.log("GENEROWANIE PDF — UKŁAD DYNAMICZNY");

    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            size: "A4",
            margins: {
                top: 54,
                bottom: 58,
                left: 50,
                right: 50
            },
            autoFirstPage: true,
            bufferPages: true,
            info: {
                Title: "Raport analizy energetycznej",
                Author: "Energia50001.pl",
                Subject: "Wstępna analiza energetyczna przedsiębiorstwa"
            }
        });

        doc.registerFont(
            "DejaVu",
            path.join(__dirname, "public", "fonts", "DejaVuSans.ttf")
        );

        const chunks = [];

        doc.on("data", chunk => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);

        try {
            const companyName =
                clean(data.companyName) ||
                "Nie podano nazwy przedsiębiorstwa";

            const date = new Date().toLocaleDateString("pl-PL");

            const years = Array.isArray(data.yearlyResults)
                ? data.yearlyResults
                : [];

            /* =============================================
               STRONA 1 — OKŁADKA
            ============================================= */

            doc.save()
                .rect(0, 0, doc.page.width, doc.page.height)
                .fill(PDF_COLORS.navy)
                .restore();

            doc.save()
                .rect(0, 0, 13, doc.page.height)
                .fill(PDF_COLORS.green)
                .restore();

            pdfText(doc, "Energia50001.pl", 58, 68, 480, {
                size: 27,
                color: PDF_COLORS.white,
                lineGap: 0
            });

            pdfText(
                doc,
                "A N A L I Z A   E N E R G E T Y C Z N A   P R Z E D S I Ę B I O R S T W",
                60,
                106,
                475,
                {
                    size: 7.5,
                    color: "#B8C9D9",
                    lineGap: 0
                }
            );

            doc.save()
                .roundedRect(60, 145, 70, 5, 2)
                .fill(PDF_COLORS.green)
                .restore();

            pdfText(doc, "Raport analizy\nenergetycznej", 60, 195, 475, {
                size: 30,
                color: PDF_COLORS.white,
                lineGap: 7
            });

            pdfText(
                doc,
                "Wstępna analiza przedsiębiorstwa",
                62,
                285,
                460,
                {
                    size: 12,
                    color: "#B8C9D9",
                    lineGap: 0
                }
            );

            pdfText(doc, companyName, 62, 385, 465, {
                size: 15,
                color: PDF_COLORS.white,
                lineGap: 3
            });

            pdfText(
                doc,
                `Okres analizy: ${
                    years.length
                        ? years.map(item => clean(item.year))
                            .filter(Boolean).join("–")
                        : "nie określono"
                }`,
                62,
                425,
                450,
                {
                    size: 9,
                    color: "#B8C9D9",
                    lineGap: 0
                }
            );

            doc.save()
                .moveTo(62, 505)
                .lineTo(535, 505)
                .lineWidth(0.8)
                .strokeColor("#38516D")
                .stroke()
                .restore();

            pdfText(doc, formatPdfNumber(data.averageTJ), 62, 535, 460, {
                size: 34,
                color: PDF_COLORS.white,
                lineGap: 0
            });

            pdfText(
                doc,
                "Średnie roczne zużycie energii [TJ]",
                66,
                580,
                450,
                {
                    size: 9,
                    color: "#B8C9D9",
                    lineGap: 0
                }
            );

            pdfText(
                doc,
                `${formatPdfNumber(data.averageGWh)} GWh / rok`,
                62,
                620,
                450,
                {
                    size: 17,
                    color: PDF_COLORS.green,
                    lineGap: 0
                }
            );

            doc.save()
                .roundedRect(60, 680, 475, 43, 7)
                .fill(PDF_COLORS.greenDark)
                .restore();

            pdfText(
                doc,
                "Wstępna analiza — wynik informacyjny",
                76,
                695,
                440,
                {
                    size: 9,
                    color: PDF_COLORS.white,
                    lineGap: 0
                }
            );

            pdfText(doc, date, 62, 770, 450, {
                size: 8,
                color: "#B8C9D9",
                lineGap: 0
            });

            /* =============================================
               STRONA 2 — PODSUMOWANIE
            ============================================= */

            doc.addPage();

            pdfText(doc, "Podsumowanie analizy", 50, 66, 495, {
                size: 20,
                color: PDF_COLORS.navy,
                lineGap: 0
            });

            pdfText(
                doc,
                "Najważniejsze informacje dotyczące zużycia energii w przedsiębiorstwie",
                50,
                96,
                495,
                {
                    size: 8.5,
                    color: "#718096",
                    lineGap: 0
                }
            );

            const cardGap = 16;
            const cardWidth = (495 - cardGap) / 2;

            pdfMetricCard(
                doc,
                50,
                145,
                cardWidth,
                82,
                formatPdfNumber(data.averageTJ) + " TJ",
                "Średnie roczne zużycie energii"
            );

            pdfMetricCard(
                doc,
                50 + cardWidth + cardGap,
                145,
                cardWidth,
                82,
                formatPdfNumber(data.averageGWh) + " GWh",
                "Odpowiednik energetyczny"
            );

            pdfMetricCard(
                doc,
                50,
                245,
                cardWidth,
                82,
                clean(data.employees) || "—",
                "Liczba pracowników"
            );

            pdfMetricCard(
                doc,
                50 + cardWidth + cardGap,
                245,
                cardWidth,
                82,
                clean(data.locations) || "—",
                "Liczba lokalizacji"
            );

            const resultY = 365;

            doc.save()
                .roundedRect(50, resultY, 495, 103, 8)
                .fill(PDF_COLORS.paleGreen)
                .restore();

            pdfText(
                doc,
                "Wynik wstępnej analizy",
                68,
                resultY + 17,
                455,
                {
                    size: 8,
                    color: PDF_COLORS.greenDark,
                    lineGap: 0
                }
            );

            pdfText(
                doc,
                `${formatPdfNumber(data.averageTJ)} TJ średniego rocznego zużycia energii`,
                68,
                resultY + 39,
                455,
                {
                    size: 13,
                    color: PDF_COLORS.navy,
                    lineGap: 0
                }
            );

            pdfText(
                doc,
                "Klasyfikacja i obowiązki przedsiębiorstwa wymagają odrębnej weryfikacji danych oraz aktualnych przepisów.",
                68,
                resultY + 67,
                455,
                {
                    size: 7.5,
                    color: "#526579",
                    lineGap: 2
                }
            );

            pdfText(doc, "Informacja o raporcie", 50, 510, 495, {
                size: 12,
                color: PDF_COLORS.navy,
                lineGap: 0
            });

            pdfText(
                doc,
                "Raport przygotowano na podstawie informacji przekazanych za pośrednictwem kalkulatora Energia50001.pl. Dokument stanowi wstępne zestawienie danych i nie zastępuje profesjonalnego audytu energetycznego ani opinii prawnej.",
                50,
                535,
                495,
                {
                    size: 8,
                    color: "#526579",
                    lineGap: 3
                }
            );

            /* =============================================
               STRONA 3 I KOLEJNE — DANE I SEKCJE
            ============================================= */

            doc.addPage();

            let y = PDF_LAYOUT.top;

            // Wykres jest jednym elementem i nie zostanie przecięty.
            y = ensureSpace(doc, y, 225, 20);
            pdfChart(doc, years, 50, y, 495, 215);
            y += 235;

            y = pdfSection(doc, "1. Dane przedsiębiorstwa", y);

            let index = 0;

            y = pdfField(doc, "Nazwa przedsiębiorstwa", data.companyName, y, index++);
            y = pdfField(doc, "NIP", data.nip, y, index++);
            y = pdfField(doc, "REGON", data.regon, y, index++);
            y = pdfField(doc, "Status VAT", data.vatStatus, y, index++);
            y = pdfField(doc, "Adres przedsiębiorstwa", data.companyAddress, y, index++);

            if (includeContact) {
                y = pdfField(doc, "Osoba kontaktowa", data.contactName, y, index++);
                y = pdfField(doc, "E-mail kontaktowy", data.contactEmail, y, index++);
                y = pdfField(doc, "Telefon kontaktowy", data.contactPhone, y, index++);
            }

            y += 7;

            y = pdfSection(doc, "2. Bilans energetyczny", y);

            index = 0;

            y = pdfField(
                doc,
                "Średnie zużycie energii",
                `${clean(data.averageTJ)} TJ`,
                y,
                index++
            );

            y = pdfField(
                doc,
                "Odpowiednik energetyczny",
                `${clean(data.averageGWh)} GWh`,
                y,
                index++
            );

            y = pdfField(
                doc,
                "Liczba uzupełnionych lat",
                data.completedYears,
                y,
                index++
            );

            years.forEach(item => {
                y = pdfField(
                    doc,
                    `Zużycie ${clean(item.year)}`,
                    `${clean(item.gj)} GJ | ${clean(item.gwh)} GWh`,
                    y,
                    index++
                );
            });

            /* =============================================
               POZOSTAŁE SEKCJE — BEZ SZTYWNEJ STRONY 4
            ============================================= */

            const addGroup = (title, fields) => {
                y = pdfSection(doc, title, y, {
                    size: 10.5,
                    lineOffset: 19,
                    headerHeight: 29
                });

                let i = 0;

                fields.forEach(([label, value]) => {
                    y = pdfField(doc, label, value, y, i++, {
                        fontSize: 7.2,
                        minHeight: 18,
                        labelWidth: 160,
                        rowGap: 0
                    });
                });

                y += 5;
            };

            addGroup("3. Charakterystyka przedsiębiorstwa", [
                ["Liczba pracowników", data.employees],
                ["Liczba lokalizacji", data.locations],
                ["Profil działalności", data.companyProfile],
                ["Realizowane procesy", data.processes],
                ["Energochłonność procesów", data.processEnergy]
            ]);

            addGroup("4. Budynki i powierzchnia", [
                ["Budynki biurowe", data.officeBuildings],
                ["Budynki przemysłowe", data.industrialBuildings],
                ["Powierzchnia budynków", data.buildingArea]
            ]);

            addGroup("5. Instalacje i infrastruktura", [
                ["Ogrzewanie", data.heating],
                ["Wentylacja", data.ventilation],
                ["Posiadane instalacje", data.installations],
                ["Szczegóły instalacji", data.installDetails]
            ]);

            addGroup("6. Modernizacje energetyczne", [
                ["Przeprowadzone modernizacje", data.modernizations]
            ]);

            addGroup("7. Dostępna dokumentacja", [
                ["Posiadane dokumenty", data.documents]
            ]);

            addGroup("8. Zakres analizy", [
                ["Oczekiwany zakres audytu", data.auditScope]
            ]);

            addGroup("9. Informacje dodatkowe", [
                ["Dodatkowe informacje", data.additionalInfo]
            ]);

            y = pdfSection(doc, "Informacja końcowa", y, {
                size: 10,
                lineOffset: 20
            });

            const finalText =
                "Niniejszy raport stanowi wstępne zestawienie danych przekazanych przez użytkownika kalkulatora Energia50001.pl. Wynik opiera się na danych zadeklarowanych przez użytkownika oraz założeniach metodycznych narzędzia. Dokument ma charakter informacyjny i nie stanowi opinii prawnej, audytu energetycznego ani ostatecznej kwalifikacji przedsiębiorstwa do obowiązków wynikających z przepisów. Ostateczna ocena wymaga weryfikacji danych przedsiębiorstwa, dokumentacji oraz aktualnych wymagań prawnych.";

            const finalLines = wrapPdfText(doc, finalText, 495, 6.7);
            const finalLineHeight = 6.7 + 1.5 + 2;

            for (let i = 0; i < finalLines.length; i++) {
                y = ensureSpace(doc, y, finalLineHeight, 0);

                const chunk = [];

                while (
                    i < finalLines.length &&
                    chunk.length < 1
                ) {
                    chunk.push(finalLines[i]);
                    i++;
                }

                i--;

                doc.font("DejaVu")
                    .fontSize(6.7)
                    .fillColor("#526579")
                    .text(chunk.join("\n"), 50, y, {
                        width: 495,
                        lineGap: 1.5,
                        height: finalLineHeight + 1
                    });

                y += finalLineHeight;
            }

            /*
             * Numeracja i stopki są dodawane dopiero po zakończeniu
             * całej treści. Ta funkcja nie dodaje żadnych stron.
             */
            addPdfFooters(doc);

            doc.end();

        } catch (error) {
            reject(error);
        }
    });
}

/* =====================================================
   KONFIGURACJA POCZTY
===================================================== */

let transporter;
let emailPreviewMode = false;

async function configureMailer() {
    if (
        process.env.SMTP_HOST &&
        process.env.SMTP_USER &&
        process.env.SMTP_PASS
    ) {
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT || 587),
            secure: process.env.SMTP_SECURE === "true",
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });

        await transporter.verify();
        console.log("Połączenie SMTP zostało skonfigurowane.");
    } else {
        const testAccount = await nodemailer.createTestAccount();

        transporter = nodemailer.createTransport({
            host: "smtp.ethereal.email",
            port: 587,
            secure: false,
            auth: {
                user: testAccount.user,
                pass: testAccount.pass
            }
        });

        emailPreviewMode = true;

        console.log("Uruchomiono testową pocztę Ethereal.");
        console.log("Konto testowe:", testAccount.user);
    }
}

/* =====================================================
   WERYFIKACJA NIP W API MINISTERSTWA FINANSÓW
===================================================== */

function validateNip(nip) {
    if (!/^\d{10}$/.test(nip)) return false;

    const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];

    const sum = weights.reduce(
        (total, weight, index) =>
            total + weight * Number(nip[index]),
        0
    );

    return sum % 11 === Number(nip[9]);
}

app.get("/api/company/:nip", async (req, res) => {
    try {
        const nip = String(req.params.nip).replace(/\D/g, "");

        if (!validateNip(nip)) {
            return res.status(400).json({
                error: "Nieprawidłowy numer NIP."
            });
        }

        const date = new Date().toISOString().slice(0, 10);
        const url = `https://wl-api.mf.gov.pl/api/search/nip/${nip}?date=${date}`;

        const response = await fetch(url);
        const result = await response.json();

        if (!response.ok || !result.result || !result.result.subject) {
            return res.status(404).json({
                error: "Nie znaleziono firmy w wykazie Ministerstwa Finansów."
            });
        }

        const subject = result.result.subject;

        return res.json({
            name: subject.name || "",
            regon: subject.regon || "",
            vatStatus: subject.statusVat || "Brak informacji",
            residenceAddress: subject.residenceAddress || "",
            workingAddress: subject.workingAddress || ""
        });

    } catch (error) {
        console.error("Błąd weryfikacji NIP:", error);

        return res.status(500).json({
            error: "Nie udało się pobrać danych firmy."
        });
    }
});

/* =====================================================
   WYSYŁKA RAPORTÓW PDF
===================================================== */

app.post("/api/send-report", async (req, res) => {
    try {
        const data = req.body || {};

        if (!clean(data.contactName)) {
            return res.status(400).json({ error: "Podaj imię i nazwisko." });
        }

        if (!clean(data.contactEmail)) {
            return res.status(400).json({ error: "Podaj adres e-mail." });
        }

        const email = clean(data.contactEmail);

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: "Podaj prawidłowy adres e-mail." });
        }

        if (!clean(data.contactPhone)) {
            return res.status(400).json({ error: "Podaj numer telefonu." });
        }

        if (data.privacyAccepted !== true) {
            return res.status(400).json({
                error: "Wymagana jest akceptacja polityki prywatności."
            });
        }

        if (!clean(data.companyName)) {
            return res.status(400).json({
                error: "Brakuje nazwy przedsiębiorstwa."
            });
        }

        if (!Array.isArray(data.yearlyResults)) {
            return res.status(400).json({
                error: "Brakuje wyników rocznego zużycia energii."
            });
        }

        if (!transporter) {
            throw new Error("Transporter poczty nie został skonfigurowany.");
        }

        const clientPDF = await createPDF(data, false);
        const internalPDF = await createPDF(data, true);

        /* WIADOMOŚĆ DLA KLIENTA */

        const clientMail = {
            from: process.env.MAIL_FROM || '"Energia50001.pl" <kontakt@energia50001.pl>',
            to: email,
            subject: "Raport analizy energetycznej – Energia50001.pl",

            text:
                "Dzień dobry,\n\n" +
                "Dziękujemy za skorzystanie z kalkulatora Energia50001.pl.\n\n" +
                "W załączniku przesyłamy raport przygotowany na podstawie " +
                "informacji przekazanych w formularzu.\n\n" +
                "W razie pytań zapraszamy do kontaktu.\n\n" +
                "Zespół Energia50001.pl",

            html: emailLayout({
                subtitle: "TWÓJ RAPORT JEST GOTOWY",
                title: "Dziękujemy za skorzystanie z naszego kalkulatora!",

                content: `
                    <p style="font-size:15px;line-height:1.8;color:#475569;">
                        Dzień dobry,
                    </p>

                    <p style="font-size:15px;line-height:1.8;color:#475569;">
                        Dziękujemy za przesłanie danych przedsiębiorstwa
                        za pośrednictwem kalkulatora Energia50001.pl.
                    </p>

                    <p style="font-size:15px;line-height:1.8;color:#475569;">
                        Na podstawie przekazanych informacji przygotowaliśmy
                        raport zawierający zestawienie danych dotyczących
                        zużycia energii oraz charakterystyki przedsiębiorstwa.
                    </p>

                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                        style="background:#F1F5F9;border-radius:10px;margin:25px 0;">
                        <tr>
                            <td style="padding:22px;">
                                <strong style="font-size:22px;color:#DC2626;">PDF</strong>
                                <span style="font-size:15px;font-weight:700;color:#0B1F3A;">
                                    Raport analizy energetycznej
                                </span>
                                <div style="font-size:12px;color:#64748B;margin-top:5px;">
                                    Dokument PDF znajduje się w załączniku.
                                </div>
                            </td>
                        </tr>
                    </table>

                    <p style="font-size:14px;line-height:1.8;color:#64748B;">
                        Raport stanowi wstępne zestawienie przekazanych danych.
                        Ostateczna ocena wymaga ich weryfikacji.
                    </p>

                    <p style="font-size:14px;line-height:1.8;color:#475569;">
                        W przypadku pytań lub potrzeby uzyskania dodatkowych
                        informacji zapraszamy do kontaktu.
                    </p>

                    <p style="font-size:14px;color:#0B1F3A;font-weight:700;">
                        Dziękujemy za zaufanie!
                    </p>
                `,

                footer: `
                    Pozdrawiamy,<br>
                    <strong style="color:#0B1F3A;">Zespół Energia50001.pl</strong><br>
                    <a href="mailto:kontakt@energia50001.pl"
                        style="color:#1E3A8A;text-decoration:none;">
                        kontakt@energia50001.pl
                    </a>
                `
            }),

            attachments: [
                {
                    filename: "raport-energetyczny.pdf",
                    content: clientPDF,
                    contentType: "application/pdf"
                }
            ]
        };

        /* WIADOMOŚĆ WEWNĘTRZNA */

        const yearlyRows = data.yearlyResults.map(item => [
            String(item.year),
            `${clean(item.gj)} GJ | ${clean(item.gwh)} GWh`
        ]);

        const internalMail = {
            from: process.env.MAIL_FROM || '"Energia50001.pl" <kontakt@energia50001.pl>',
            to: INTERNAL_EMAIL,
            replyTo: email,
            subject: "Nowe zgłoszenie – " + clean(data.companyName),

            text:
                "Nowe zgłoszenie z kalkulatora Energia50001.pl.\n\n" +
                "Firma: " + clean(data.companyName) + "\n" +
                "Osoba kontaktowa: " + clean(data.contactName) + "\n" +
                "E-mail: " + email + "\n" +
                "Telefon: " + clean(data.contactPhone) + "\n" +
                "Średnie zużycie: " + clean(data.averageTJ) + " TJ\n\n" +
                "Szczegółowe dane znajdują się w wiadomości HTML i załączonym PDF.",

            html: emailLayout({
                subtitle: "POWIADOMIENIE WEWNĘTRZNE",
                title: "Otrzymano nowe zgłoszenie z kalkulatora",

                content: `
                    <div style="background:#ECFDF5;border-left:4px solid #22C55E;padding:15px 18px;margin-bottom:25px;border-radius:5px;">
                        <strong style="font-size:14px;color:#166534;">
                            Nowa analiza energetyczna
                        </strong>
                        <div style="font-size:13px;color:#475569;margin-top:5px;">
                            Przedsiębiorstwo: ${escapeHtml(data.companyName)}
                        </div>
                    </div>

                    ${emailSection("1. Dane osoby kontaktowej", [
                        ["Imię i nazwisko", data.contactName],
                        ["Adres e-mail", data.contactEmail],
                        ["Numer telefonu", data.contactPhone]
                    ])}

                    ${emailSection("2. Dane przedsiębiorstwa", [
                        ["Nazwa przedsiębiorstwa", data.companyName],
                        ["NIP", data.nip],
                        ["REGON", data.regon],
                        ["Status VAT", data.vatStatus],
                        ["Adres przedsiębiorstwa", data.companyAddress],
                        ["Liczba pracowników", data.employees],
                        ["Liczba lokalizacji", data.locations]
                    ])}

                    ${emailSection("3. Bilans energetyczny", [
                        ["Średnie zużycie energii", clean(data.averageTJ) + " TJ"],
                        ["Odpowiednik energetyczny", clean(data.averageGWh) + " GWh"],
                        ["Liczba uzupełnionych lat", data.completedYears]
                    ])}

                    ${emailSection("4. Roczne zużycie energii", yearlyRows)}

                    ${emailSection("5. Charakterystyka przedsiębiorstwa", [
                        ["Profil działalności", data.companyProfile],
                        ["Główne procesy technologiczne", data.processes],
                        ["Energia wykorzystywana w procesach", data.processEnergy]
                    ])}

                    ${emailSection("6. Budynki i powierzchnia", [
                        ["Budynki biurowe", data.officeBuildings],
                        ["Hale przemysłowe i magazynowe", data.industrialBuildings],
                        ["Powierzchnia budynków", data.buildingArea]
                    ])}

                    ${emailSection("7. Instalacje i infrastruktura", [
                        ["Ogrzewanie", data.heating],
                        ["Wentylacja i klimatyzacja", data.ventilation],
                        ["Posiadane instalacje", data.installations],
                        ["Szczegóły instalacji", data.installDetails]
                    ])}

                    ${emailSection("8. Modernizacje energetyczne", [
                        ["Przeprowadzone modernizacje", data.modernizations]
                    ])}

                    ${emailSection("9. Dostępna dokumentacja", [
                        ["Posiadane dokumenty", data.documents]
                    ])}

                    ${emailSection("10. Zakres analizy", [
                        ["Oczekiwany zakres audytu", data.auditScope]
                    ])}

                    ${emailSection("11. Informacje dodatkowe", [
                        ["Dodatkowe informacje", data.additionalInfo]
                    ])}

                    <div style="background:#EFF6FF;border-left:4px solid #1E3A8A;padding:16px 18px;margin-top:25px;border-radius:5px;">
                        <strong style="font-size:14px;color:#0B1F3A;">
                            Raport wewnętrzny PDF
                        </strong>
                        <div style="font-size:13px;color:#475569;margin-top:6px;">
                            Pełny dokument z danymi kontaktowymi klienta
                            został dołączony do tej wiadomości.
                        </div>
                    </div>
                `,

                footer: `
                    Wiadomość wygenerowana automatycznie przez kalkulator
                    <strong style="color:#0B1F3A;">Energia50001.pl</strong>.<br>
                    Adres klienta do odpowiedzi: ${escapeHtml(email)}
                `
            }),

            attachments: [
                {
                    filename: "raport-energetyczny-wewnetrzny.pdf",
                    content: internalPDF,
                    contentType: "application/pdf"
                }
            ]
        };

        /* WYSYŁKA OBU WIADOMOŚCI */

        const results = await Promise.allSettled([
            transporter.sendMail(clientMail),
            transporter.sendMail(internalMail)
        ]);

        const labels = [
            "WIADOMOŚĆ KLIENCKA",
            "WIADOMOŚĆ WEWNĘTRZNA"
        ];

        let failed = false;

        results.forEach((result, index) => {
            console.log(`\n--- ${labels[index]} ---`);

            if (result.status === "fulfilled") {
                console.log("WYSŁANO");
                console.log("Message ID:", result.value.messageId);

                if (emailPreviewMode) {
                    console.log(
                        "Podgląd:",
                        nodemailer.getTestMessageUrl(result.value)
                    );
                }
            } else {
                failed = true;
                console.error("BŁĄD WYSYŁKI:", result.reason);
            }
        });

        if (failed) {
            return res.status(500).json({
                error: "Nie udało się wysłać obu wiadomości. Sprawdź logi serwera."
            });
        }

        return res.json({
            success: true,
            message: emailPreviewMode
                ? "Obie wiadomości przygotowano w Ethereal."
                : "Obie wiadomości zostały wysłane."
        });

    } catch (error) {
        console.error("Błąd wysyłania raportu:", error);

        return res.status(500).json({
            error: "Nie udało się wysłać raportu. Spróbuj ponownie później."
        });
    }
});

/* =====================================================
   URUCHOMIENIE SERWERA
===================================================== */

async function startServer() {
    try {
        await configureMailer();

        app.listen(PORT, () => {
            console.log(`Serwer działa na porcie ${PORT}`);
        });

    } catch (error) {
        console.error("Nie udało się uruchomić serwera:", error);
        process.exit(1);
    }
}

startServer();
