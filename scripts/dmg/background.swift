import AppKit

let size = NSSize(width: 680, height: 244)
let ink = NSColor(srgbRed: 0.10, green: 0.17, blue: 0.27, alpha: 1)
let blue = NSColor(srgbRed: 0.04, green: 0.38, blue: 0.80, alpha: 1)

func label(_ text: String, _ x: CGFloat, _ top: CGFloat, _ points: CGFloat,
           _ weight: NSFont.Weight = .regular, _ color: NSColor = ink) {
    let line = NSAttributedString(string: text, attributes: [
        .font: NSFont.systemFont(ofSize: points, weight: weight), .foregroundColor: color
    ])
    let left = x == 0 ? (size.width - line.size().width) / 2 : x
    line.draw(at: NSPoint(x: left, y: size.height - top - line.size().height))
}

for scale in [1, 2] {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width) * scale,
        pixelsHigh: Int(size.height) * scale, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = size
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    NSColor.white.setFill()
    NSRect(origin: .zero, size: size).fill()
    label("将 Flowx 拖到「应用程序」", 0, 26, 23, .semibold)
    label("→", 0, 91, 62, .medium, blue)

    NSGraphicsContext.current = nil
    let name = scale == 1 ? "install.png" : "install@2x.png"
    let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name))
}
