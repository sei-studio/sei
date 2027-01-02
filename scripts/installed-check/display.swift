// display.swift [mode ...]: lists the modes of the main display and takes the first wanted one it has ("1920x1080", "1280x720@2x").
import CoreGraphics
import Foundation
let d = CGMainDisplayID()
let all = CGDisplayCopyAllDisplayModes(d, [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanTrue] as CFDictionary) as! [CGDisplayMode]
func name(_ m: CGDisplayMode) -> String { "\(m.width)x\(m.height)" + (m.pixelWidth > m.width ? "@2x" : "") }
print("modes: " + all.map { "\(name($0)):\(Int($0.refreshRate))" }.joined(separator: " "))
if CommandLine.arguments.dropFirst().first == "park" {
  let b = CGDisplayBounds(d)
  print("parked: \(CGWarpMouseCursorPosition(CGPoint(x: b.maxX - 1, y: b.midY)).rawValue)")
  exit(0)
}
for want in CommandLine.arguments.dropFirst() {
  guard let m = all.first(where: { name($0) == want }) else { continue }
  var c: CGDisplayConfigRef?
  CGBeginDisplayConfiguration(&c)
  CGConfigureDisplayWithDisplayMode(c, d, m, nil)
  print("set \(want): \(CGCompleteDisplayConfiguration(c, .permanently).rawValue)")
  break
}
if let m = CGDisplayCopyDisplayMode(d) { print("now: \(name(m)), \(m.pixelWidth)x\(m.pixelHeight) pixels") }
