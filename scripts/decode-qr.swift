// Local macOS Vision decoder for the synthetic QR acceptance test.
import AppKit
import Vision
guard CommandLine.arguments.count == 2,
      let image = NSImage(contentsOfFile: CommandLine.arguments[1]),
      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    exit(1)
}
let request = VNDetectBarcodesRequest()
request.symbologies = [.qr]
try VNImageRequestHandler(cgImage: cgImage).perform([request])
guard let result = request.results?.first?.payloadStringValue else { exit(2) }
// Caller captures this privately. Never forward the payload to test logs.
print(result)
