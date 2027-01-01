import AppKit
import Foundation
import Security
import SwiftUI

enum RuntimeIdentity {
    // A different profile namespace prevents older builds from initiating a connection.
    static let service = "cn.lemoai.notivoice.next.v21"
    static let directory = "NotiVoice Next/2.1"
    static let profileKey = "connectedDeviceV21"
}

struct ConnectionInvite {
    let origin: String
    private let ticket: String

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "notivoice", parts.host == "connect",
              parts.user == nil, parts.password == nil, parts.port == nil,
              parts.fragment == nil, parts.path.isEmpty,
              let items = parts.queryItems, items.count == 2,
              let origin = DeviceTransport.origin(items.first(where: { $0.name == "origin" })?.value ?? ""),
              let ticket = items.first(where: { $0.name == "ticket" })?.value,
              ticket.utf8.count == 32,
              ticket.range(of: "^[A-Za-z0-9_-]{32}$", options: .regularExpression) != nil else { return nil }
        self.origin = origin
        self.ticket = ticket
    }

    // Only the user-confirmed origin is shown; never serialize a full invite in diagnostics.
    func claim(using session: URLSession = DeviceTransport.session) async throws -> (DeviceProfile, Int) {
        guard let url = URL(string: origin) else { throw URLError(.badURL) }
        var request = URLRequest(url: url.appendingPathComponent("device/claim"), timeoutInterval: 12)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["ticket": ticket, "name": "Mac"])
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        struct Grant: Decodable { let id: String; let token: String; let cursor: Int }
        let grant = try JSONDecoder().decode(Grant.self, from: data)
        let profile = DeviceProfile(base: origin, id: grant.id, token: grant.token)
        guard profile.valid, grant.cursor >= 0 else { throw URLError(.badServerResponse) }
        return (profile, grant.cursor)
    }
}

final class DeviceTransport: NSObject, URLSessionTaskDelegate {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: DeviceTransport(), delegateQueue: nil)
    }()

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func origin(_ value: String) -> String? {
        guard value.utf8.count <= 300,
              value.range(of: #"\Ahttps?://(?:[A-Za-z0-9.-]+|\[::1\])(?::[0-9]{1,5})?/?\z"#, options:.regularExpression) != nil,
              var parts = URLComponents(string: value),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.scheme == "https" || ["127.0.0.1","localhost","[::1]","::1"].contains(host),
              (1...65535).contains(parts.port ?? 443) else { return nil }
        parts.path = ""
        parts.host = host
        if parts.port == (parts.scheme == "https" ? 443 : 80) { parts.port = nil }
        return parts.url?.absoluteString
    }

    static func disconnect(base: String, token: String, using session: URLSession) async -> Bool {
        guard origin(base) == base, let url = URL(string:base), !token.isEmpty else { return false }
        var request = URLRequest(url:url.appendingPathComponent("device/disconnect"),timeoutInterval:8)
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField:"Authorization")
        guard let (data,response) = try? await session.data(for:request),
              let status = (response as? HTTPURLResponse)?.statusCode else { return false }
        struct Receipt: Decodable { let ok: Bool }
        return status == 401 || (status == 200 && (try? JSONDecoder().decode(Receipt.self,from:data))?.ok == true)
    }
}

struct DeviceProfile: Codable {
    let base: String
    let id: String
    let token: String
    var valid: Bool {
        UUID(uuidString:id) != nil && DeviceTransport.origin(base) == base &&
        token.range(of: #"\Anv_device_[A-Za-z0-9_-]{32}\z"#,options:.regularExpression) != nil
    }

    var folder: String { "profiles/" + id }
    private static func query(_ id:String) -> [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:RuntimeIdentity.service + ".profile", kSecAttrAccount as String:id]
    }

    func saveSecret() throws {
        var q = Self.query(id)
        q[kSecValueData as String] = try JSONEncoder().encode(self)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw URLError(.cannotCreateFile) }
    }

    static func load(_ id: String) -> DeviceProfile? {
        guard UUID(uuidString:id) != nil else { return nil }
        var q = query(id)
        q[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&result) == errSecSuccess,
              let data = result as? Data,
              let profile = try? JSONDecoder().decode(Self.self,from:data),
              profile.id == id, profile.valid else { return nil }
        return profile
    }

    static func forget(_ id:String) -> Bool {
        guard UUID(uuidString:id) != nil else { return false }
        let result = SecItemDelete(query(id) as CFDictionary)
        return result == errSecSuccess || result == errSecItemNotFound
    }

    func prepare(in root: URL, cursor: Int) throws -> Persistence {
        guard valid, cursor >= 0 else { throw URLError(.badServerResponse) }
        let dir = root.appendingPathComponent(folder)
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        let path = dir.appendingPathComponent("notivoice.sqlite").path
        guard !FileManager.default.fileExists(atPath:path) else { throw URLError(.cannotCreateFile) }
        let db = try Persistence(path:path)
        try db.setState("device_id",id)
        try db.setCursor(cursor)
        try db.setState("bootstrapped","1")
        return db
    }
}

struct DeviceConnectionView: View {
    @ObservedObject var store: VoiceStore
    @State private var confirming = false

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            if let base = store.workspace {
                Label(store.health == .invalidToken ? "需要重新连接" : "已连接的网站",systemImage:"desktopcomputer")
                Text(base).textSelection(.enabled)
                Text("本机编号 " + store.connectionName).font(.caption).foregroundStyle(.secondary)
                HStack {
                    Button("打开网页管理") { if let url = URL(string:base) { NSWorkspace.shared.open(url) } }
                    Button("断开连接",role:.destructive) { confirming = true }
                        .confirmationDialog("断开此网站？本机停止接收，历史记录保留在原目录。",isPresented:$confirming) {
                            Button("断开连接",role:.destructive) { Task { await store.disconnect() } }
                            Button("取消",role:.cancel) {}
                        }
                }.disabled(store.changingConnection)
            }
            Text("登录 NotiVoice 网页，点击「连接 Mac」，然后在这台 Mac 上确认。重新连接或更换网站也使用同一步骤。")
                .foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            if !store.connectionFeedback.isEmpty { Text(store.connectionFeedback).font(.callout) }
        }
    }
}

@MainActor final class ConnectionDelegate: NSObject, NSApplicationDelegate {
    let store = VoiceStore()
    private var presenting = false

    func application(_ application: NSApplication, open urls: [URL]) {
        guard !presenting, !store.changingConnection else { return }
        presenting = true
        defer { presenting = false }
        application.activate(ignoringOtherApps:true)
        guard urls.count == 1, let url = urls.first, let invite = ConnectionInvite(url) else {
            display("无法识别连接请求", "请从已登录的 NotiVoice 网页重新点击「连接 Mac」。")
            return
        }
        let alert = NSAlert()
        alert.messageText = "允许此网站向这台 Mac 发送通知？"
        var info = "请核对网站地址，只连接你信任的网站。\n\n" + invite.origin
        if let old = store.workspace { info += "\n\n确认后将断开原网站 " + old + "，并使用独立的播放记录。" }
        alert.informativeText = info
        alert.addButton(withTitle:"连接")
        alert.addButton(withTitle:"取消").keyEquivalent = "\u{1b}"
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        Task {
            let success = await store.connect(invite)
            display(success ? "已连接 NotiVoice" : "未能连接",store.connectionFeedback)
        }
    }

    private func display(_ title:String, _ info:String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = info
        alert.runModal()
    }
}
