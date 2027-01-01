import Foundation

/// Only fixed categories and bounded numeric timing/status fields can leave the
/// synthesis request. Never retain URL, request/response headers, body, audio,
/// source text, voice/dictionary ID, NSError description or userInfo.
enum FishDiagnosticKind: String, Equatable {
    case playable, httpStatus, redirect, invalidHTTP, unsupportedMIME, invalidSize, invalidFrame, decodeFailed
    case timeout, dns, connection, tls, cancelled, networkOther
    case cacheWrite, playback, cacheDirectory, freeScopeUnverified, invalidModel

    var label: String {
        switch self {
        case .playable: return "MP3 已验证"
        case .httpStatus: return "HTTP 拒绝或服务异常"
        case .redirect: return "重定向已拒绝"
        case .invalidHTTP: return "非 HTTP 响应"
        case .unsupportedMIME: return "响应类型不是 MP3"
        case .invalidSize: return "音频响应为空或大小无效"
        case .invalidFrame: return "MP3 帧头无效"
        case .decodeFailed: return "MP3 解码失败"
        case .timeout: return "网络请求超时"
        case .dns: return "域名解析失败"
        case .connection: return "连接失败或中断"
        case .tls: return "TLS 连接失败"
        case .cancelled: return "请求取消"
        case .networkOther: return "网络请求失败（类型未证）"
        case .cacheWrite: return "音频缓存写入失败"
        case .playback: return "音频播放失败"
        case .cacheDirectory: return "音频缓存目录未配置"
        case .freeScopeUnverified: return "免费模型响应作用域未核实，不使用音频"
        case .invalidModel: return "请求模型身份不一致"
        }
    }

    static func network(_ error: Error, redirectDenied: Bool) -> Self {
        if redirectDenied { return .redirect }
        if error is CancellationError { return .cancelled }
        // Do not interpolate or retain error/domain, URL or userInfo.
        let ns = error as NSError
        guard ns.domain == NSURLErrorDomain else { return .networkOther }
        switch URLError.Code(rawValue: ns.code) {
        case .timedOut: return .timeout
        case .cannotFindHost, .dnsLookupFailed: return .dns
        case .cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet, .internationalRoamingOff, .dataNotAllowed: return .connection
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected, .clientCertificateRequired: return .tls
        case .httpTooManyRedirects, .redirectToNonExistentLocation: return .redirect
        case .cancelled: return .cancelled
        default: return .networkOther
        }
    }
}

enum FishMIMEKind: String, Equatable {
    case mp3, json, html, text, other, missing
    static func classify(_ mime: String?) -> Self {
        switch mime?.lowercased() {
        case "audio/mpeg": return .mp3
        case "application/json", "application/problem+json": return .json
        case "text/html", "application/xhtml+xml": return .html
        case "text/plain": return .text
        case nil, "": return .missing
        default: return .other
        }
    }
}

enum FishFreeScopeEvidence: String, Equatable {
    case matched, missing, generic, mismatch, unavailable
    var label: String {
        switch self {
        case .matched:return "与所选免费模型匹配"
        case .missing:return "缺少作用域"
        case .generic:return "仅TTS通用作用域"
        case .mismatch:return "与所选模型不匹配"
        case .unavailable:return "未取得HTTP响应"
        }
    }
}

struct FishNetworkTiming: Equatable {
    var ttfbMs: Int?
    var responseMs: Int?
    var transactions: Int?

    static func milliseconds(from start: Date?, to end: Date?) -> Int? {
        guard let start, let end else { return nil }
        let seconds = end.timeIntervalSince(start)
        guard seconds.isFinite, seconds >= 0, seconds <= 3600 else { return nil }
        return Int((seconds * 1000).rounded())
    }
}

struct FishSpeechDiagnostic: Equatable {
    var kind: FishDiagnosticKind
    var httpStatus: Int? = nil
    var mime: FishMIMEKind? = nil
    var elapsedMs: Int? = nil // monotonic, around the single request
    var firstBodyMs: Int? = nil // explicitly measured only for the user-started no-play probe
    var bodyComplete: Bool = false
    var timing = FishNetworkTiming()
    var freeScope: FishFreeScopeEvidence? = nil
    var requestedModel: String? = nil

    var safeLine: String {
        if elapsedMs == nil { return "Fish \(kind.label) · 未发送 Fish 网络请求" }
        let status = httpStatus.map { String($0) } ?? "—"
        let mimeClass = mime?.rawValue ?? "—"
        let elapsed = elapsedMs.map { "\($0)ms" } ?? "—"
        let firstBody = firstBodyMs.map { "\($0)ms" } ?? "不可测"
        let completion = bodyComplete ? "完整" : "未完成"
        let firstByte = timing.ttfbMs.map { "\($0)ms" } ?? "不可测"
        let transfer = timing.responseMs.map { "\($0)ms" } ?? "不可测"
        let transactionCount = timing.transactions.map { String($0) } ?? "—"
        let model = requestedModel.flatMap { FishModelPolicy.supported.contains($0) ? " · 请求模型 \($0)" : nil } ?? ""
        let scope = freeScope.map { " · 免费限额作用域 \($0.label)" } ?? ""
        return "Fish \(kind.label) · HTTP \(status) · 类型 \(mimeClass) · 请求总耗时 \(elapsed) · TTFB \(firstByte) · 首响应体字节 \(firstBody) · 响应接收 \(transfer)（\(completion)） · 事务 \(transactionCount)" + model + scope
    }
}

struct FishSpeechFetch {
    let data: Data?
    let diagnostic: FishSpeechDiagnostic
}

/// Per-task evidence only; shared DeviceTransport's redirect denial is mirrored
/// here so passing a task delegate cannot relax the existing redirect policy.
final class FishTaskEvidence: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var timing = FishNetworkTiming()
    private var denied = false

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        lock.lock(); denied = true; lock.unlock()
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        let count = metrics.transactionMetrics.count
        var measured = FishNetworkTiming(transactions: count)
        // A cached result, redirect, retry/auth or other multi-transaction load
        // has no single defensible TTFB. Do not fabricate a split from elapsed.
        if count == 1, metrics.redirectCount == 0, let transaction = metrics.transactionMetrics.first,
           transaction.resourceFetchType == .networkLoad {
            measured.ttfbMs = FishNetworkTiming.milliseconds(from: transaction.requestStartDate, to: transaction.responseStartDate)
            measured.responseMs = FishNetworkTiming.milliseconds(from: transaction.responseStartDate, to: transaction.responseEndDate)
        }
        lock.lock(); timing = measured; lock.unlock()
    }

    func snapshot() -> (FishNetworkTiming, Bool) {
        lock.lock(); defer { lock.unlock() }
        return (timing, denied)
    }
}
