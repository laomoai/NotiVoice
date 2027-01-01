import Foundation
import CryptoKit
import AVFoundation

/// Server-managed, immutable Fish Audio dictionary version. Both fields are
/// optional as a pair; no local replacement rules, no resolution API or scope.
struct FishDictionaryReference: Equatable, Codable {
    let id: String
    let version: String

    static let defaultsKey = "fishPronunciationReference"
    static func read(from defaults: UserDefaults) -> (id: String, version: String) {
        guard let object = defaults.object(forKey: defaultsKey) else { return ("", "") }
        guard let values = object as? [String], values.count == 2 else { return ("", "无效配置，请重新填写") }
        return (values[0], values[1])
    }
    static func write(_ reference: FishDictionaryReference?, to defaults: UserDefaults) {
        if let reference { defaults.set([reference.id, reference.version], forKey: defaultsKey) }
        else { defaults.removeObject(forKey: defaultsKey) }
    }
    static func parse(id rawID: String, version rawVersion: String) throws -> FishDictionaryReference? {
        let id = rawID.trimmingCharacters(in: .whitespacesAndNewlines)
        let version = rawVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        if id.isEmpty && version.isEmpty { return nil }
        // Fish's documented generated IDs are 32 hex characters. Also accept
        // canonical UUID spelling; refuse display labels, "latest", URLs, and text.
        let pattern = #"^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$"#
        guard id.range(of: pattern, options: .regularExpression) != nil,
              version.range(of: pattern, options: .regularExpression) != nil,
              id.caseInsensitiveCompare(version) != .orderedSame else {
            throw FishSpeechConfigurationError.dictionary
        }
        return FishDictionaryReference(id: id, version: version)
    }
}

enum FishSpeechConfigurationError: Error, LocalizedError, Equatable {
    case model, dictionary, retiredModel, key, voice
    var errorDescription: String? {
        switch self {
        case .model: return "语音模型不受支持，请选择官方列表中的模型；不会发送可能按默认付费模型计费的请求。"
        case .dictionary: return "发音词典需同时填写有效的词典 ID 和已发布版本 ID，或两项都留空；不接受 V1、latest 或网页链接。"
        case .retiredModel: return "S1 已退役，请明确选择其他模型；不会自动替换成付费模型。"
        case .key: return "Fish Audio API Key 格式无效。"
        case .voice: return "音色 ID 不能包含竖线 | 或控制字符，请重新复制有效音色 ID；不会发送请求。"
        }
    }
}

enum FishModelPolicy {
    static let legacyFreeModel = "s2.1-pro-free"
    static let newFreeModel = "s3-pro-free"
    // Preferred for unconfigured users only; an existing explicit selection is
    // preserved. Official deprecation page says old ID is still served by old
    // model, NOT automatically routed to S3. Keep exact model identity.
    static let defaultModel = legacyFreeModel
    static let supported = Set([legacyFreeModel, newFreeModel, "s3-pro", "s2.1-pro", "s2-pro", "drama-3", "s1"])
    static let freeProbeModels = [legacyFreeModel, newFreeModel]
    static let detectedScopeKey = "detectedFreeModelScopesV1"

    static func effective(_ raw: String, now: Date = Date()) throws -> String {
        let model = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard supported.contains(model) else { throw FishSpeechConfigurationError.model }
        // S1 requests after retirement are served as s3-pro. Refuse instead of
        // silently selecting a different engine on the user's behalf.
        if model == "s1" {
            let retirement = ISO8601DateFormatter().date(from: "2027-01-01T00:00:00Z")!
            if now >= retirement { throw FishSpeechConfigurationError.retiredModel }
        }
        return model
    }

    static func selectedFree(_ raw: String) -> String? {
        guard let model=try? effective(raw), freeProbeModels.contains(model) else { return nil }
        return model
    }

    static func freeScope(_ response: HTTPURLResponse?, model: String) -> FishFreeScopeEvidence? {
        guard freeProbeModels.contains(model) else { return nil }
        guard let response else { return .unavailable }
        guard let value=response.value(forHTTPHeaderField:"ratelimit-scope")?.trimmingCharacters(in:.whitespacesAndNewlines), !value.isEmpty else { return .missing }
        if value == "tts:"+model { return .matched }
        if value == "tts" { return .generic }
        return .mismatch // never retain the raw header
    }
}

struct FishSpeechPlan {
    let request: URLRequest
    let cacheFilename: String
    let dictionary: FishDictionaryReference?
    let effectiveModel: String

    static func normalizedVoice(_ raw: String) throws -> String {
        let voice = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !voice.contains("|"), voice.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }) else {
            throw FishSpeechConfigurationError.voice
        }
        return voice
    }

    static func make(text: String, rawModel: String, voice rawVoice: String, key rawKey: String,
                     dictionaryID: String = "", versionID: String = "", now: Date = Date()) throws -> FishSpeechPlan {
        let model = try FishModelPolicy.effective(rawModel, now: now)
        let voice = try normalizedVoice(rawVoice)
        let dictionary = try FishDictionaryReference.parse(id: dictionaryID, version: versionID)
        let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty, key.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }) else {
            throw FishSpeechConfigurationError.key
        }

        var req = URLRequest(url: URL(string: "https://api.fish.audio/v1/tts")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 45
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(model, forHTTPHeaderField: "model")
        var body: [String: Any] = ["text": text, "format": "mp3"]
        if !voice.isEmpty { body["reference_id"] = voice }
        if let dictionary { body["pronunciation_dictionary"] = [["id": dictionary.id, "version": dictionary.version]] }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        // Preserve the exact old cache identity when no dictionary is configured
        // (and the model itself is unchanged). Pin the real model and immutable
        // IDs for dictionary-enabled synthesis. The API key is never cached.
        let cacheInput: Data
        if let dictionary {
            cacheInput = try JSONEncoder().encode(["notivoice-pronunciation-v1", model, voice, text, dictionary.id, dictionary.version])
        } else {
            cacheInput = Data("\(model)|\(voice)|\(text)".utf8)
        }
        let digest = SHA256.hash(data: cacheInput).map { String(format: "%02x", $0) }.joined()
        return FishSpeechPlan(request: req, cacheFilename: digest + ".mp3", dictionary: dictionary, effectiveModel: model)
    }

    /// Exactly one call; no paid fallback model and no retry without a dictionary.
    /// A 200 response is audio evidence, not proof that Fish resolved the dictionary.
    func fetch(using session: URLSession, observeFirstBody: Bool = false) async -> FishSpeechFetch {
        // Production uses make(), but refuse a stale/mismatched/missing model
        // header even at the single transport boundary. Never rely on defaults.
        guard (try? FishModelPolicy.effective(effectiveModel)) == effectiveModel,
              request.value(forHTTPHeaderField:"model") == effectiveModel else {
            return FishSpeechFetch(data:nil,diagnostic:FishSpeechDiagnostic(kind:.invalidModel))
        }
        let evidence = FishTaskEvidence()
        let started = DispatchTime.now().uptimeNanoseconds
        func elapsed() -> Int { Int((DispatchTime.now().uptimeNanoseconds - started) / 1_000_000) }
        var firstBody: Int?
        var seenHTTP: HTTPURLResponse?
        func result(_ kind: FishDiagnosticKind, data: Data?, complete: Bool, spent: Int) -> FishSpeechFetch {
            var (timing, _) = evidence.snapshot()
            // Do not claim a complete transfer duration after error, cancel or cap.
            if !complete { timing.responseMs = nil }
            let status = seenHTTP.flatMap { (100...599).contains($0.statusCode) ? $0.statusCode : nil }
            let scope=FishModelPolicy.freeScope(seenHTTP,model:effectiveModel)
            // A generic TTS concurrency scope or missing/mismatched header
            // does not establish the selected free route. Do not play/cache or
            // claim successful free detection. The request may already have
            // executed; never retry or change model to compensate.
            let verifiedKind = kind == .playable && scope != nil && scope != .matched ? FishDiagnosticKind.freeScopeUnverified : kind
            return FishSpeechFetch(data: verifiedKind == .playable ? data : nil,
                diagnostic: FishSpeechDiagnostic(kind: verifiedKind, httpStatus: status, mime: seenHTTP.map { FishMIMEKind.classify($0.mimeType) }, elapsedMs: spent, firstBodyMs: firstBody, bodyComplete: complete, timing: timing, freeScope:scope, requestedModel:effectiveModel))
        }
        do {
            let data: Data, response: URLResponse
            if observeFirstBody {
                // Explicit no-play probe only. Consume one response; no audio
                // playback, disk cache or retry. First readable body byte is
                // not guaranteed to be the first decodable audio frame.
                let (bytes, headers) = try await session.bytes(for: request, delegate: evidence)
                seenHTTP = headers as? HTTPURLResponse
                var collected = Data()
                for try await byte in bytes {
                    if firstBody == nil { firstBody = elapsed() }
                    if collected.count >= 16 * 1024 * 1024 {
                        bytes.task.cancel()
                        return result(.invalidSize, data:nil, complete:false, spent:elapsed())
                    }
                    collected.append(byte)
                }
                data = collected; response = headers
            } else {
                (data, response) = try await session.data(for: request, delegate: evidence)
                seenHTTP = response as? HTTPURLResponse
            }
            let spent = elapsed()
            let (_, redirectDenied) = evidence.snapshot()
            let kind = redirectDenied ? .redirect : FishMP3Response.classify(data, response: response)
            return result(kind, data:data, complete:true, spent:spent)
        } catch {
            let spent = elapsed()
            let (_, redirectDenied) = evidence.snapshot()
            return result(FishDiagnosticKind.network(error, redirectDenied: redirectDenied), data:nil, complete:false, spent:spent)
        }
    }

    func audio(using session: URLSession) async -> Data? {
        await fetch(using: session).data
    }

}

/// A successful HTTP status proves transport only. Fish documents audio/mpeg;
/// reject JSON/error bodies, fake ID3 and malformed MP3 before claiming model
/// availability or writing an audio cache. Validation never calls play().
enum FishMP3Response {
    static func classify(_ data: Data, response: URLResponse) -> FishDiagnosticKind {
        guard let http = response as? HTTPURLResponse else { return .invalidHTTP }
        if [300,301,302,303,305,307,308].contains(http.statusCode) { return .redirect }
        guard http.statusCode == 200 else { return .httpStatus }
        guard http.mimeType?.lowercased() == "audio/mpeg" else { return .unsupportedMIME }
        guard data.count >= 8, data.count <= 16 * 1024 * 1024 else { return .invalidSize }
        guard hasMP3FrameHeader(data) else { return .invalidFrame }
        guard let audio = try? AVAudioPlayer(data: data, fileTypeHint: AVFileType.mp3.rawValue),
              audio.duration.isFinite, audio.duration > 0, audio.numberOfChannels > 0 else { return .decodeFailed }
        return .playable
    }

    static func isPlayable(_ data: Data, response: URLResponse) -> Bool {
        classify(data, response: response) == .playable
    }

    private static func hasMP3FrameHeader(_ data: Data) -> Bool {
        func byte(_ offset: Int) -> UInt8 { data[data.startIndex + offset] }
        var offset = 0
        if data.count >= 3 && byte(0) == 0x49 && byte(1) == 0x44 && byte(2) == 0x33 {
            guard data.count >= 10, (2...4).contains(Int(byte(3))),
                  (6...9).allSatisfy({ byte($0) < 128 }) else { return false }
            let size = (6...9).reduce(0) { ($0 << 7) | Int(byte($1)) }
            let footer = byte(3) == 4 && (byte(5) & 0x10) != 0 ? 10 : 0
            offset = 10 + size + footer
        }
        guard offset <= data.count - 4, byte(offset) == 0xff,
              (byte(offset + 1) & 0xe0) == 0xe0 else { return false }
        let b1 = byte(offset + 1), b2 = byte(offset + 2)
        // Valid MPEG version, Layer III, bitrate index and sample rate index.
        let version = (b1 >> 3) & 3, layer = (b1 >> 1) & 3
        let bitrate = b2 >> 4, sampleRate = (b2 >> 2) & 3
        return version != 1 && layer == 1 && bitrate > 0 && bitrate < 15 && sampleRate != 3
    }
}
