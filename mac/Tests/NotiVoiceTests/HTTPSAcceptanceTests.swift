import XCTest
import Security
@testable import NotiVoice

// Trust only the temporary localhost certificate in this test process.
private final class LocalTrust: NSObject, URLSessionDelegate {
    let anchor: SecCertificate
    init(_ anchor: SecCertificate) { self.anchor = anchor }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.host == "127.0.0.1",
              let trust = challenge.protectionSpace.serverTrust,
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust,true) == errSecSuccess,
              SecTrustEvaluateWithError(trust,nil) else { completionHandler(.cancelAuthenticationChallenge,nil); return }
        completionHandler(.useCredential,URLCredential(trust:trust))
    }
}

final class HTTPSAcceptanceTests: XCTestCase {
    @MainActor func testNativeConnection() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["NV_TLS_DIR"], let base = env["NV_TLS_BASE"], let password = env["NV_TLS_PASSWORD"],
              let url = URL(string:base), url.host == "127.0.0.1", DeviceTransport.origin(base) == base else {
            throw XCTSkip("Run node scripts/https-acceptance.mjs")
        }
        let root = URL(fileURLWithPath:dir)
        let client: URLSession
        if url.scheme == "https" {
        let cert = try Data(contentsOf:root.appendingPathComponent("local.der"))
        let trust = LocalTrust(try XCTUnwrap(SecCertificateCreateWithData(nil,cert as CFData)))
        client = URLSession(configuration:.ephemeral, delegate:trust, delegateQueue:nil)
        } else { client = URLSession(configuration:.ephemeral, delegate:DeviceTransport(),delegateQueue:nil) }
        defer { client.invalidateAndCancel() }
        func web(_ path:String, _ payload:[String:Any]? = nil) async throws -> [String:Any] {
            var request = URLRequest(url:url.appendingPathComponent(path))
            if let payload {
                request.httpMethod = "POST"
                request.httpBody = try JSONSerialization.data(withJSONObject:payload)
                request.setValue(base,forHTTPHeaderField:"Origin")
                request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            }
            let (data,response) = try await client.data(for:request)
            guard let r = response as? HTTPURLResponse, (200...201).contains(r.statusCode) else {
                throw URLError(.badServerResponse)
            }
            return try XCTUnwrap(JSONSerialization.jsonObject(with:data) as? [String:Any])
        }
        _ = try await web("web/login",["email":"owner@example.invalid","password":password])
        let app = try await web("web/apps",["name":"Mac test","prefix":"行情","slot":2,"enabled":true,"translate":true])
        let hook = "h/" + (try XCTUnwrap(app["secret"] as? String))
        _ = try await web(hook,["text":"before"])
        let link = try await web("web/connect",[:])
        let invite = try XCTUnwrap(ConnectionInvite(try XCTUnwrap(URL(string:try XCTUnwrap(link["url"] as? String)))))
        XCTAssertEqual(invite.origin,base)
        _ = try await web(hook,["text":"Price exited channel [3400, 3500] (at 3501)"])
        let store = VoiceStore(sandboxRoot:root,transport:client)
        store.enabled = true
        store.scheduleOn = false
        store.volume = 0
        store.pauseOtherAudio = false
        let connected = await store.connect(invite)
        XCTAssertTrue(connected)
        XCTAssertEqual(store.workspace,base)
        await store.poll()
        for _ in 0..<250 {
            if !store.history.isEmpty {break}
            try await Task.sleep(nanoseconds:100_000_000)
        }
        await store.flushAcks()
        let state = try await web("web/state")
        let messages = try XCTUnwrap(state["messages"] as? [[String:Any]])
        XCTAssertEqual(store.history.count,1)
        XCTAssertEqual(store.history.first?.text,"行情，价格离开3400至3500区间，当前3501。")
        XCTAssertEqual(store.history.first?.voiceSlot,2)
        XCTAssertEqual(messages.first?["content"] as? String,"Price exited channel [3400, 3500] (at 3501)")
        XCTAssertEqual(messages.first?["status"] as? String,"已播报")
        XCTAssertEqual(messages.last?["status"] as? String,"待接收")
        let devices = try XCTUnwrap(state["devices"] as? [[String:Any]])
        let id = try XCTUnwrap(devices.first?["id"] as? String)
        XCTAssertTrue(id.hasPrefix(store.connectionName))
        _ = try await web("web/revoke",["id":id])
        await store.poll()
        XCTAssertEqual(store.health,.invalidToken)
        await store.disconnect()
        XCTAssertNil(store.workspace)
        XCTAssertTrue(store.history.isEmpty)
        let second = try await web("web/connect",[:])
        let fresh = try XCTUnwrap(ConnectionInvite(try XCTUnwrap(URL(string:try XCTUnwrap(second["url"] as? String)))))
        let again = await store.connect(fresh)
        XCTAssertTrue(again)
        await store.poll()
        XCTAssertTrue(store.history.isEmpty)
        await store.disconnect()
        let after = try await web("web/state")
        XCTAssertEqual((after["devices"] as? [[String:Any]])?.count,0)
    }
}
