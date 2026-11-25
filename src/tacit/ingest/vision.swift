// Local OCR only. Coordinates are normalized from top-left; all output needs review.
import Foundation
import Vision
import ImageIO
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = false
do {
    try VNImageRequestHandler(url: url, options: [:]).perform([request])
    let observations = request.results ?? []
    let rows: [[String: Any]] = observations.enumerated().compactMap { index, item in
        guard let candidate = item.topCandidates(1).first else { return nil }
        let box = item.boundingBox
        return ["id": "OCR" + String(format: "%05d", index + 1),
                "locator": "region:" + String(index + 1),
                "text": candidate.string, "confidence": candidate.confidence,
                "bbox": [box.minX, 1 - box.maxY, box.width, box.height]]
    }
    let data = try JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
} catch { exit(2) }
