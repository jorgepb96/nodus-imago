// imago-docs: reads the pages of a PDF for Nodus Imago on macOS.
//
// For each page it decides whether the page carries real text (born-digital)
// or is a scanned image, possibly with an invisible OCR layer added by the
// scanner. Real text is read from the file; scanned pages are recognised
// again with Apple's Vision framework, which runs on this computer, needs no
// download and reads far better than most embedded OCR layers. A two-page
// spread scanned as one image is read as two pages.
//
// It speaks JSON lines on stdin/stdout, one request and one answer at a time:
//   {"op":"open","path":"…"}                → {"ok":true,"pages":N}
//   {"op":"page","index":0,"ocr":true}       → {"ok":true,"parts":[…]}
//   {"op":"close"}                           → {"ok":true}
// Only one page is held in memory at a time.
import AppKit
import CoreGraphics
import Foundation
import PDFKit
import Vision

struct Line: Encodable {
    let text: String
    let x: Double, y: Double, w: Double, h: Double
    let conf: Double?
}
struct Part: Encodable {
    let kind: String   // text | plate | blank
    let source: String // layer | ocr | none
    let lines: [Line]
}

// MARK: Page classification (content stream, without decoding images)

final class PageScan {
    var largestImage = 0       // pixels of the largest image drawn
    var coverage = 0.0         // largest share of the page one image covers
    var textShows = 0          // text-showing operators
    var invisibleText = false  // text render mode 3 or fully transparent: an OCR layer over a scan
    var depth = 0
    var pageArea = 1.0
    var ctm = CGAffineTransform.identity
    var stack: [CGAffineTransform] = []
}

private func scanStream(_ stream: CGPDFContentStreamRef, _ scan: PageScan) {
    let table = CGPDFOperatorTableCreate()!
    let show: CGPDFOperatorCallback = { _, info in
        Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue().textShows += 1
    }
    for op in ["Tj", "TJ", "'", "\""] { CGPDFOperatorTableSetCallback(table, op, show) }
    CGPDFOperatorTableSetCallback(table, "Tr") { scanner, info in
        var mode: CGPDFInteger = 0
        if CGPDFScannerPopInteger(scanner, &mode), mode == 3 {
            Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue().invisibleText = true
        }
    }
    CGPDFOperatorTableSetCallback(table, "q") { _, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        scan.stack.append(scan.ctm)
    }
    CGPDFOperatorTableSetCallback(table, "Q") { _, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        if let last = scan.stack.popLast() { scan.ctm = last }
    }
    CGPDFOperatorTableSetCallback(table, "cm") { scanner, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        var v = [CGPDFReal](repeating: 0, count: 6)
        for i in (0..<6).reversed() { guard CGPDFScannerPopNumber(scanner, &v[i]) else { return } }
        scan.ctm = CGAffineTransform(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5]).concatenating(scan.ctm)
    }
    CGPDFOperatorTableSetCallback(table, "gs") { scanner, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        var namePointer: UnsafePointer<CChar>?
        guard CGPDFScannerPopName(scanner, &namePointer), let namePointer,
              let object = CGPDFContentStreamGetResource(CGPDFScannerGetContentStream(scanner), "ExtGState", namePointer) else { return }
        var state: CGPDFDictionaryRef?
        guard CGPDFObjectGetValue(object, .dictionary, &state), let state else { return }
        var alpha: CGPDFReal = 1
        if CGPDFDictionaryGetNumber(state, "ca", &alpha), alpha == 0 { scan.invisibleText = true }
    }
    CGPDFOperatorTableSetCallback(table, "BI") { _, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        scan.largestImage = max(scan.largestImage, 1)
    }
    CGPDFOperatorTableSetCallback(table, "Do") { scanner, info in
        let scan = Unmanaged<PageScan>.fromOpaque(info!).takeUnretainedValue()
        var namePointer: UnsafePointer<CChar>?
        guard CGPDFScannerPopName(scanner, &namePointer), let namePointer else { return }
        let stream = CGPDFScannerGetContentStream(scanner)
        guard let object = CGPDFContentStreamGetResource(stream, "XObject", namePointer) else { return }
        var xobject: CGPDFStreamRef?
        guard CGPDFObjectGetValue(object, .stream, &xobject), let xobject,
              let dictionary = CGPDFStreamGetDictionary(xobject) else { return }
        var subtype: UnsafePointer<CChar>?
        guard CGPDFDictionaryGetName(dictionary, "Subtype", &subtype), let subtype else { return }
        let kind = String(cString: subtype)
        if kind == "Image" {
            var width: CGPDFInteger = 0, height: CGPDFInteger = 0
            CGPDFDictionaryGetInteger(dictionary, "Width", &width)
            CGPDFDictionaryGetInteger(dictionary, "Height", &height)
            scan.largestImage = max(scan.largestImage, Int(width) * Int(height))
            // The unit square of the image, as the current transform places it.
            let area = abs(scan.ctm.a * scan.ctm.d - scan.ctm.b * scan.ctm.c)
            scan.coverage = max(scan.coverage, Double(area) / scan.pageArea)
        } else if kind == "Form", scan.depth < 3 {
            // Scanners often wrap the page image in a form.
            var resources: CGPDFDictionaryRef?
            CGPDFDictionaryGetDictionary(dictionary, "Resources", &resources)
            let inner = CGPDFContentStreamCreateWithStream(xobject, resources ?? dictionary, stream)
            var matrix: CGPDFArrayRef?
            let saved = scan.ctm
            if CGPDFDictionaryGetArray(dictionary, "Matrix", &matrix), let matrix, CGPDFArrayGetCount(matrix) == 6 {
                var v = [CGPDFReal](repeating: 0, count: 6)
                for i in 0..<6 { CGPDFArrayGetNumber(matrix, i, &v[i]) }
                scan.ctm = CGAffineTransform(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5]).concatenating(scan.ctm)
            }
            scan.depth += 1
            scanStream(inner, scan)
            scan.depth -= 1
            scan.ctm = saved
        }
    }
    let scanner = CGPDFScannerCreate(stream, table, Unmanaged.passUnretained(scan).toOpaque())
    CGPDFScannerScan(scanner)
}

func classify(_ page: CGPDFPage) -> PageScan {
    let scan = PageScan()
    let box = page.getBoxRect(.mediaBox)
    scan.pageArea = max(1, Double(box.width * box.height))
    scanStream(CGPDFContentStreamCreateWithPage(page), scan)
    return scan
}

// MARK: Text layer

func layerLines(_ page: PDFPage) -> [Line] {
    let box = page.bounds(for: .mediaBox)
    guard box.width > 0, box.height > 0,
          let selection = page.selection(for: box) else { return [] }
    var lines: [Line] = []
    for line in selection.selectionsByLine() {
        guard let text = line.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { continue }
        let b = line.bounds(for: page)
        lines.append(Line(
            text: text,
            x: Double((b.minX - box.minX) / box.width),
            y: Double((box.maxY - b.maxY) / box.height),
            w: Double(b.width / box.width),
            h: Double(b.height / box.height),
            conf: nil))
    }
    return lines
}

// MARK: Rendering and OCR

/// The page as a greyscale image, rotated as it is shown, about 300 dpi.
func render(_ page: CGPDFPage) -> CGImage? {
    let box = page.getBoxRect(.mediaBox)
    let rotated = page.rotationAngle % 180 != 0
    let width = rotated ? box.height : box.width, height = rotated ? box.width : box.height
    guard width > 0, height > 0 else { return nil }
    let longest = max(width, height)
    let scale = min(300.0 / 72.0, (width / height > 1.15 ? 4600 : 3400) / longest)
    let pw = Int(width * scale), ph = Int(height * scale)
    guard let context = CGContext(data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: pw, height: ph))
    context.interpolationQuality = .high
    context.scaleBy(x: scale, y: scale)
    context.concatenate(page.getDrawingTransform(.mediaBox, rect: CGRect(x: 0, y: 0, width: width, height: height), rotate: 0, preserveAspectRatio: true))
    context.drawPDFPage(page)
    return context.makeImage()
}

/// Share of dark pixels, on a coarse grid: ink on the page.
func ink(_ image: CGImage) -> Double {
    let w = 120, h = max(1, Int(Double(image.height) / Double(image.width) * 120))
    var pixels = [UInt8](repeating: 255, count: w * h)
    guard let context = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return 0 }
    context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    return Double(pixels.filter { $0 < 110 }.count) / Double(pixels.count)
}

/// Languages written in Latin letters that Vision reads, for a second look.
let latinLanguages = ["en-US", "es-ES", "fr-FR", "de-DE", "it-IT", "pt-BR"]

/// Letters of a script other than Latin among the lines, as a share of all letters.
func foreignShare(_ lines: [Line]) -> Double {
    var letters = 0, foreign = 0
    for line in lines {
        for scalar in line.text.unicodeScalars where CharacterSet.letters.contains(scalar) {
            letters += 1
            if (0x0370...0x03FF).contains(scalar.value) || (0x0400...0x04FF).contains(scalar.value) { foreign += 1 }
        }
    }
    return letters == 0 ? 0 : Double(foreign) / Double(letters)
}

func recognise(_ image: CGImage) throws -> [Line] {
    let lines = try recognise(image, languages: nil)
    // Ornate capitals can make the language guess wrong ("ву" for "BY"). When
    // only some of the page came out Greek or Cyrillic, read it again as Latin
    // script; a page truly in those scripts is left as it is.
    let share = foreignShare(lines)
    if share > 0 && share < 0.5 {
        let again = try recognise(image, languages: latinLanguages)
        if foreignShare(again) < share { return again }
    }
    return lines
}

func recognise(_ image: CGImage, languages: [String]?) throws -> [Line] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if let languages {
        request.recognitionLanguages = languages
    } else if #available(macOS 13.0, *) {
        request.automaticallyDetectsLanguage = true
    }
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return (request.results ?? []).compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let b = observation.boundingBox
        return Line(text: candidate.string, x: Double(b.minX), y: Double(1 - b.maxY),
                    w: Double(b.width), h: Double(b.height), conf: Double(candidate.confidence))
    }
}

/// Lines of a region, with a second look in two overlapping halves when a
/// page with ink gives nothing (a large photograph can hide a small text).
func readRegion(_ image: CGImage) throws -> Part {
    var lines = try recognise(image)
    let inked = ink(image)
    // A photograph is mostly ink; a page of text, or text beside a small
    // picture, much less. Only the second deserves a second look.
    if lines.isEmpty && inked > 0.01 && inked < 0.3 {
        let h = image.height, cut = Int(Double(h) * 0.55)
        for (top, height) in [(0, cut), (h - cut, cut)] {
            guard let half = image.cropping(to: CGRect(x: 0, y: top, width: image.width, height: height)) else { continue }
            for line in try recognise(half) {
                let y = (Double(top) + line.y * Double(height)) / Double(h)
                let hh = line.h * Double(height) / Double(h)
                if !lines.contains(where: { abs($0.y - y) < hh * 0.5 && $0.text == line.text }) {
                    lines.append(Line(text: line.text, x: line.x, y: y, w: line.w, h: hh, conf: line.conf))
                }
            }
        }
        lines.sort { $0.y == $1.y ? $0.x < $1.x : $0.y < $1.y }
    }
    let characters = lines.reduce(0) { $0 + $1.text.count }
    let kind = lines.isEmpty ? (inked > 0.01 ? "plate" : "blank") : (characters < 220 && inked > 0.12 ? "plate" : "text")
    return Part(kind: kind, source: "ocr", lines: lines)
}

/// The image at a fraction of its size, in grey.
func shrink(_ image: CGImage, _ factor: Double) -> CGImage? {
    let w = max(1, Int(Double(image.width) * factor)), h = max(1, Int(Double(image.height) * factor))
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    return context.makeImage()
}

/// A region that Vision refuses is tried once more, smaller; if it still
/// fails, the page is marked unread and the rest of the book goes on.
func readSafely(_ image: CGImage) -> Part {
    if let part = try? readRegion(image) { return part }
    if let smaller = shrink(image, 0.6), let part = try? readRegion(smaller) { return part }
    return Part(kind: "plate", source: "none", lines: [])
}

func ocrPage(_ page: CGPDFPage) -> [Part] {
    guard let image = render(page) else { return [Part(kind: "blank", source: "none", lines: [])] }
    // A two-page spread is read as two pages.
    if Double(image.width) / Double(image.height) > 1.15 {
        let half = image.width / 2
        return [0, 1].compactMap { side in
            guard let region = image.cropping(to: CGRect(x: side * half, y: 0, width: half, height: image.height)) else { return nil }
            return readSafely(region)
        }
    }
    return [readSafely(image)]
}

// MARK: Protocol

struct Request: Decodable {
    let op: String
    let path: String?
    let index: Int?
    let ocr: Bool?
}

var document: PDFDocument?
let encoder = JSONEncoder()

func reply(_ object: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"ok\":false}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}
func replyParts(_ parts: [Part]) {
    var data = Data("{\"ok\":true,\"parts\":".utf8)
    data.append((try? encoder.encode(parts)) ?? Data("[]".utf8))
    data.append(Data("}\n".utf8))
    FileHandle.standardOutput.write(data)
}

/// The first reading on a machine makes macOS compile the OCR model for the
/// Neural Engine, which can take a minute. Meanwhile Vision answers with a
/// fallback that drops accents (ä, é…). One small reading on the Neural Engine
/// waits for that compilation, once, before any page is read.
var warmedUp = false
func warmUp() {
    if warmedUp { return }
    warmedUp = true
    guard #available(macOS 14.0, *) else { return }
    let probe = VNRecognizeTextRequest()
    guard let devices = try? probe.supportedComputeStageDevices[.main],
          let engine = devices.first(where: { String(describing: type(of: $0)).contains("NeuralEngine") }) else { return }
    let w = 320, h = 64
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: w, height: h))
    guard let image = context.makeImage() else { return }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    request.setComputeDevice(engine, for: .main)
    try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
}

func handle(_ request: Request) throws {
    switch request.op {
    case "open":
        guard let path = request.path, let opened = PDFDocument(url: URL(fileURLWithPath: path)) else {
            return reply(["ok": false, "error": "No se pudo abrir el PDF."])
        }
        if opened.isLocked { return reply(["ok": false, "error": "El PDF está protegido con contraseña."]) }
        document = opened
        reply(["ok": true, "pages": opened.pageCount])
    case "page":
        guard let document, let index = request.index, index >= 0, index < document.pageCount,
              let page = document.page(at: index), let cg = page.pageRef else {
            return reply(["ok": false, "error": "Página no encontrada."])
        }
        autoreleasepool {
            let scan = classify(cg)
            // An image over most of the page is a scan; text on it is an OCR layer.
            let scanned = (scan.coverage >= 0.6 && scan.largestImage >= 400 * 400)
                || (scan.largestImage >= 500 * 500 && (scan.textShows == 0 || scan.invisibleText))
            if !scanned && page.rotation == 0 {
                let lines = layerLines(page)
                if !lines.isEmpty { return replyParts([Part(kind: "text", source: "layer", lines: lines)]) }
                if scan.largestImage == 0 { return replyParts([Part(kind: "blank", source: "layer", lines: [])]) }
            }
            if request.ocr == false {
                // No OCR wanted: the embedded layer, if any, is all there is.
                let lines = layerLines(page)
                return replyParts([Part(kind: lines.isEmpty ? "plate" : "text", source: lines.isEmpty ? "none" : "layer", lines: lines)])
            }
            warmUp()
            replyParts(ocrPage(cg))
        }
    case "close":
        document = nil
        reply(["ok": true])
    default:
        reply(["ok": false, "error": "Operación desconocida."])
    }
}

setvbuf(stdout, nil, _IONBF, 0)
while let line = readLine(strippingNewline: true) {
    guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else {
        reply(["ok": false, "error": "Petición no válida."])
        continue
    }
    do { try handle(request) } catch { reply(["ok": false, "error": error.localizedDescription]) }
    if request.op == "close" { break }
}
