/* Table downloads: CSV and Excel (.xlsx), made in the page with no library
   (2026-12-23, for the Prospecting monthly reports).
     cols  [{ label, type: "text" | "date" | "money" | "int", width }]
     rows  arrays of cell values in the columns' order; a date is
           "YYYY-MM-DD", an empty cell null or "".
   FbExport.csv(cols, rows) -> string; FbExport.xlsx(sheet, cols, rows) ->
   Uint8Array; FbExport.save(filename, data, mime) downloads it. */
(function (root) {
  "use strict";
  function blank(v) { return v == null || v === ""; }

  // ── CSV ──
  function csvCell(v, type) {
    if (blank(v)) return "";
    if (type === "money") return Number(v).toFixed(2);
    var s = String(v);
    // Text a spreadsheet would run as a formula stays text.
    if (type === "text" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function csv(cols, rows) {
    var out = [cols.map(function (c) { return csvCell(c.label, "text"); }).join(",")];
    rows.forEach(function (r) { out.push(cols.map(function (c, i) { return csvCell(r[i], c.type); }).join(",")); });
    // The byte order mark makes Excel read accents correctly.
    return "\ufeff" + out.join("\r\n") + "\r\n";
  }

  // ── Excel ──
  function xml(s) {
    return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function colName(i) {
    var s = "";
    for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
    return s;
  }
  // Excel's day number: days since 1899-12-30.
  function serial(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) / 86400000 + 25569 : null;
  }
  // Cell styles, in cellXfs' order below.
  var STYLE = { text: 0, head: 1, date: 2, money: 3, int: 4 };
  function cellXml(v, type, ref) {
    if (blank(v)) return "";
    var n = type === "date" ? serial(v) : type === "money" || type === "int" ? Number(v) : null;
    if (n != null && isFinite(n)) return '<c r="' + ref + '" s="' + STYLE[type] + '"><v>' + n + "</v></c>";
    return '<c r="' + ref + '" t="inlineStr"' + (type === "head" ? ' s="1"' : "") + '><is><t xml:space="preserve">' + xml(v) + "</t></is></c>";
  }
  var HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  var MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  var REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  var PKG = "http://schemas.openxmlformats.org/package/2006/";
  var CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  function xlsx(sheet, cols, rows) {
    // Sheet names: at most 31 characters, none of \ / ? * [ ] :
    var name = String(sheet).replace(/[\\\/?*\[\]:]/g, " ").slice(0, 31) || "Sheet1";
    var range = "A1:" + colName(cols.length - 1) + (rows.length + 1);
    var data = ['<row r="1">' + cols.map(function (c, i) { return cellXml(c.label, "head", colName(i) + 1); }).join("") + "</row>"];
    rows.forEach(function (r, y) {
      data.push('<row r="' + (y + 2) + '">' + cols.map(function (c, i) { return cellXml(r[i], c.type, colName(i) + (y + 2)); }).join("") + "</row>");
    });
    return zip([
      ["[Content_Types].xml", HEAD + '<Types xmlns="' + PKG + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + CT + 'sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + CT + 'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="' + CT + 'styles+xml"/></Types>'],
      ["_rels/.rels", HEAD + '<Relationships xmlns="' + PKG + 'relationships"><Relationship Id="rId1" Type="' + REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ["xl/workbook.xml", HEAD + '<workbook xmlns="' + MAIN + '" xmlns:r="' + REL + '"><sheets><sheet name="' + xml(name) + '" sheetId="1" r:id="rId1"/></sheets>' +
        '<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">\'' + xml(name.replace(/'/g, "''")) + "'!" +
        range.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2") + "</definedName></definedNames></workbook>"],
      ["xl/_rels/workbook.xml.rels", HEAD + '<Relationships xmlns="' + PKG + 'relationships"><Relationship Id="rId1" Type="' + REL + '/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="' + REL + '/styles" Target="styles.xml"/></Relationships>'],
      ["xl/styles.xml", HEAD + '<styleSheet xmlns="' + MAIN + '"><numFmts count="2"><numFmt numFmtId="164" formatCode="mmm\\ d\\,\\ yyyy"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0.00;\\-&quot;$&quot;#,##0.00"/></numFmts>' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        "<borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>" +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
        '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
        '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
      // Bold headers that stay in view, with Excel's filter arrows.
      ["xl/worksheets/sheet1.xml", HEAD + '<worksheet xmlns="' + MAIN + '"><dimension ref="' + range + '"/>' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        "<cols>" + cols.map(function (c, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (c.width || 16) + '" customWidth="1"/>'; }).join("") + "</cols>" +
        "<sheetData>" + data.join("") + '</sheetData><autoFilter ref="' + range + '"/></worksheet>'],
    ]);
  }

  // ── Zip, stored (no compression) ──
  var crcTable = null;
  function crc32(b) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    var x = 0xffffffff;
    for (var i = 0; i < b.length; i++) x = crcTable[(x ^ b[i]) & 255] ^ (x >>> 8);
    return (x ^ 0xffffffff) >>> 0;
  }
  function zip(files) {
    var enc = new TextEncoder();
    var parts = [], dir = [], at = 0;
    var now = new Date();
    var time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    var date = now.getFullYear() - 1980 << 9 | now.getMonth() + 1 << 5 | now.getDate();
    // sig, then [value, byte size] pairs, little endian.
    function head(fields) {
      var len = fields.reduce(function (n, f) { return n + f[1]; }, 0);
      var v = new DataView(new ArrayBuffer(len)), p = 0;
      fields.forEach(function (f) { if (f[1] === 4) v.setUint32(p, f[0], true); else v.setUint16(p, f[0], true); p += f[1]; });
      return new Uint8Array(v.buffer);
    }
    files.forEach(function (f) {
      var name = enc.encode(f[0]), body = enc.encode(f[1]);
      // version 2.0, UTF-8 names, stored
      var same = [[20, 2], [0x800, 2], [0, 2], [time, 2], [date, 2], [crc32(body), 4], [body.length, 4], [body.length, 4], [name.length, 2], [0, 2]];
      parts.push(head([[0x04034b50, 4]].concat(same)), name, body);
      dir.push(head([[0x02014b50, 4], [20, 2]].concat(same, [[0, 2], [0, 2], [0, 2], [0, 4], [at, 4]])), name);
      at += 30 + name.length + body.length;
    });
    var dirLen = dir.reduce(function (n, b) { return n + b.length; }, 0);
    var all = parts.concat(dir, [head([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [dirLen, 4], [at, 4], [0, 2]])]);
    var out = new Uint8Array(all.reduce(function (n, b) { return n + b.length; }, 0)), p = 0;
    all.forEach(function (b) { out.set(b, p); p += b.length; });
    return out;
  }

  function save(filename, data, mime) {
    var url = URL.createObjectURL(new Blob([data], { type: mime }));
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  root.FbExport = { csv: csv, xlsx: xlsx, save: save,
    CSV: "text/csv;charset=utf-8", XLSX: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
})(typeof window !== "undefined" ? window : globalThis);
