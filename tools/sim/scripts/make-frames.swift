// Generates synthetic iOS-like portrait frames plus Vision OCR boxes for the fake phone.
// Usage: swift tools/sim/scripts/make-frames.swift tools/sim/frames/ios-home
// Output per frame: NNNN.jpg (longest side 1024) and NNNN.ocr.json ([OcrBox], normalized, top-left origin).
import AppKit
import Foundation
import Vision

let outDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."
let W: CGFloat = 1206, H: CGFloat = 2622 // iPhone 16 Pro portrait pixels
let outLongSide: CGFloat = 1024

enum Item {
  case text(String, CGFloat, CGFloat, CGFloat, NSColor, Bool) // text, x, y(top), size, color, bold
  case rect(CGRect, NSColor, CGFloat)                         // rect (top-left coords), color, corner radius
}

func statusBar(_ dark: Bool) -> [Item] {
  let c: NSColor = dark ? .white : .black
  return [.text("9:41", 110, 50, 50, c, true)]
}

func homeScreen() -> [Item] {
  var items: [Item] = [.rect(CGRect(x: 0, y: 0, width: W, height: H), NSColor(calibratedRed: 0.16, green: 0.30, blue: 0.55, alpha: 1), 0)]
  items += statusBar(true)
  let apps = ["Messages", "Calendar", "Photos", "Camera", "Mail", "Clock", "Maps", "Weather",
              "Notes", "Reminders", "Settings", "Shortcuts", "Safari", "Music", "Phone", "Files"]
  let colors: [NSColor] = [.systemGreen, .white, .systemYellow, .darkGray, .systemBlue, .black, .systemTeal, .systemCyan,
                           .systemYellow, .white, .gray, .systemPurple, .systemBlue, .systemPink, .systemGreen, .systemBlue]
  for (i, name) in apps.enumerated() {
    let col = CGFloat(i % 4), row = CGFloat(i / 4)
    let x = 90 + col * 270, y = 260 + row * 330
    items.append(.rect(CGRect(x: x, y: y, width: 190, height: 190), colors[i], 44))
    items.append(.text(name, x + 95, y + 215, 40, .white, false))
  }
  items.append(.rect(CGRect(x: 420, y: 2280, width: 366, height: 90), NSColor(white: 1, alpha: 0.25), 45))
  items.append(.text("Search", 603, 2300, 40, .white, false))
  return items
}

func listScreen(title: String, back: String?, rows: [(String, String?)]) -> [Item] {
  var items: [Item] = [.rect(CGRect(x: 0, y: 0, width: W, height: H), NSColor(white: 0.95, alpha: 1), 0)]
  items += statusBar(false)
  if let back { items.append(.text("‹ \(back)", 150, 190, 50, .systemBlue, false)) }
  items.append(.text(title, 60, 300, 100, .black, true))
  items.append(.rect(CGRect(x: 50, y: 470, width: W - 100, height: CGFloat(rows.count) * 140), .white, 36))
  for (i, row) in rows.enumerated() {
    let y = 470 + CGFloat(i) * 140
    items.append(.text(row.0, 100, y + 44, 50, .black, false))
    if let v = row.1 { items.append(.text(v, W - 100, y + 44, 50, .gray, false)) }
  }
  return items
}

func messagesScreen() -> [Item] {
  var items: [Item] = [.rect(CGRect(x: 0, y: 0, width: W, height: H), .white, 0)]
  items += statusBar(false)
  items.append(.text("‹ Messages", 170, 190, 50, .systemBlue, false))
  items.append(.text("Me", 603, 330, 56, .black, true))
  items.append(.rect(CGRect(x: 560, y: 700, width: 590, height: 130), .systemBlue, 60))
  items.append(.text("Running late, see you at 7", 600, 735, 44, .white, false))
  items.append(.text("Delivered", W - 140, 850, 36, .gray, false))
  items.append(.rect(CGRect(x: 50, y: 2300, width: W - 100, height: 120), NSColor(white: 0.93, alpha: 1), 60))
  items.append(.text("iMessage", 210, 2335, 46, .gray, false))
  items.append(.text("Send", W - 150, 2335, 46, .systemBlue, true))
  return items
}

let screens: [[Item]] = [
  homeScreen(),
  listScreen(title: "Settings", back: nil, rows: [("Wi-Fi", "Home"), ("Bluetooth", "On"), ("General", nil), ("Accessibility", nil),
                                                  ("Display & Brightness", nil), ("Battery", nil), ("Privacy & Security", nil)]),
  listScreen(title: "General", back: "Settings", rows: [("About", nil), ("Software Update", nil), ("AirDrop", nil),
                                                        ("Keyboard", nil), ("Language & Region", nil)]),
  listScreen(title: "About", back: "General", rows: [("Name", "Test iPhone"), ("iOS Version", "27.0.1"), ("Model Name", "iPhone 16 Pro"),
                                                     ("Capacity", "128 GB"), ("Available", "71.2 GB")]),
  messagesScreen(),
]

func render(_ items: [Item]) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(W), pixelsHigh: Int(H), bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  let ctx = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.current = ctx
  ctx.cgContext.translateBy(x: 0, y: H)
  ctx.cgContext.scaleBy(x: 1, y: -1) // top-left origin
  for item in items {
    switch item {
    case let .rect(r, color, radius):
      color.setFill()
      NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius).fill()
    case let .text(s, x, y, size, color, bold):
      let font = bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
      let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
      let str = NSAttributedString(string: s, attributes: attrs)
      let sz = str.size()
      // Right-align values near the right edge, center app labels, else left-align.
      var dx = x
      if x > W - 200 { dx = x - sz.width } else if x > 80 && x < W - 200 && size <= 44 && !bold && s.count < 14 && y > 400 && y < 1700 { dx = x - sz.width / 2 }
      ctx.cgContext.saveGState()
      ctx.cgContext.translateBy(x: dx, y: y + sz.height)
      ctx.cgContext.scaleBy(x: 1, y: -1)
      str.draw(at: .zero)
      ctx.cgContext.restoreGState()
    }
  }
  NSGraphicsContext.restoreGraphicsState()
  return rep
}

func downscale(_ rep: NSBitmapImageRep) -> CGImage {
  let scale = outLongSide / max(W, H)
  let w = Int((W * scale).rounded()), h = Int((H * scale).rounded())
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  ctx.interpolationQuality = .high
  ctx.draw(rep.cgImage!, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage()!
}

struct Box: Encodable { let text: String; let x, y, w, h, conf: Double }

func ocr(_ image: CGImage) throws -> [Box] {
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: image).perform([req])
  let r4 = { (v: Double) in (v * 10000).rounded() / 10000 }
  return (req.results ?? []).compactMap { obs in
    guard let cand = obs.topCandidates(1).first else { return nil }
    let b = obs.boundingBox // normalized, bottom-left origin
    return Box(text: cand.string, x: r4(b.minX), y: r4(1 - b.maxY), w: r4(b.width), h: r4(b.height), conf: r4(Double(cand.confidence)))
  }.sorted { ($0.y, $0.x) < ($1.y, $1.x) }
}

try FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted, .sortedKeys]
for (i, items) in screens.enumerated() {
  let name = String(format: "%04d", i + 1)
  let img = downscale(render(items))
  let jpeg = NSBitmapImageRep(cgImage: img).representation(using: .jpeg, properties: [.compressionFactor: 0.7])!
  try jpeg.write(to: URL(fileURLWithPath: "\(outDir)/\(name).jpg"))
  let boxes = try ocr(img)
  try (enc.encode(boxes) + Data("\n".utf8)).write(to: URL(fileURLWithPath: "\(outDir)/\(name).ocr.json"))
  print("\(name).jpg \(img.width)x\(img.height) \(jpeg.count) bytes, \(boxes.count) OCR boxes")
}
