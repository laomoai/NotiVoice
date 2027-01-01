import XCTest
import Foundation
import CryptoKit
import SwiftUI
import AppKit
@testable import NotiVoice

private final class FishFixtureProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var captured: [URLRequest] = []
    private static var status = 200
    // Local 0.18-second silent mono MP3 generated for this fixture only
    // (ffmpeg anullsrc/libmp3lame, no protected audio or live TTS).
    static let validMP3 = Data(base64Encoded:"SUQzAwAAAAAAIlRTU0UAAAAOAAAATGF2ZjYxLjcuMTAwAAAAAAAAAAAAAAD/+xDEAAPAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVf/7EsQpg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVf/7EMRTg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sSxH0DwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sQxKcDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xLE0IPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xDE1gPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EsTVg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==")!
    private static var audio = validMP3
    private static var mime = "audio/mpeg"
    private static var failure: Error?
    private static var delay: TimeInterval = 0
    private static var scope: String? = "__fixture-match__"
    static func reset(status: Int = 200, audio: Data = validMP3, mime: String = "audio/mpeg", failure: Error? = nil, delay: TimeInterval = 0, scope: String? = "__fixture-match__") {
        lock.lock(); defer { lock.unlock() }
        captured.removeAll()
        self.status = status
        self.audio = audio
        self.mime = mime
        self.failure = failure
        self.delay = delay
        self.scope = scope
    }
    static var calls: [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return captured
    }
    // Intercept *all* calls; a malformed route fails locally, never hits network.
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        // URLSession.bytes(for:) may present its POST body as a stream to this
        // all-intercepting synthetic protocol. Capture the actual fixture bytes.
        var capturedRequest=request
        if capturedRequest.httpBody == nil, let stream=request.httpBodyStream {
            stream.open(); defer {stream.close()}
            var body=Data(), buffer=[UInt8](repeating:0,count:1024)
            while body.count<64*1024 {
                let count=stream.read(&buffer,maxLength:buffer.count)
                if count<=0 {break};body.append(contentsOf:buffer.prefix(count))
            }
            capturedRequest.httpBody=body
        }
        Self.lock.lock()
        Self.captured.append(capturedRequest)
        let status = Self.status, audio = Self.audio, mime = Self.mime, failure = Self.failure, delay = Self.delay, scope=Self.scope
        Self.lock.unlock()
        guard request.url?.absoluteString == "https://api.fish.audio/v1/tts" else {
            client?.urlProtocol(self,didFailWithError:URLError(.unsupportedURL));return
        }
        let send = { [self] in
            if let failure { client?.urlProtocol(self,didFailWithError:failure); return }
            var headers=["Content-Type":mime]
            let fixtureScope=scope == "__fixture-match__" ? request.value(forHTTPHeaderField:"model").map{"tts:"+$0} : scope
            if let fixtureScope {headers["ratelimit-scope"]=fixtureScope}
            let response = HTTPURLResponse(url:request.url!,statusCode:status,httpVersion:"HTTP/1.1",headerFields:headers)!
            client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
            client?.urlProtocol(self,didLoad:audio)
            client?.urlProtocolDidFinishLoading(self)
        }
        if delay > 0 { DispatchQueue.global().asyncAfter(deadline:.now()+delay,execute:send) }
        else { send() }
    }
    override func stopLoading() {}
}

final class FishPronunciationTests: XCTestCase {
    // Artificial identifier values. Never read a user's real dictionary/key.
    private let dictA = String(repeating:"a",count:32)
    private let dictB = String(repeating:"b",count:32)
    private let verA = String(repeating:"1",count:32)
    private let verB = String(repeating:"2",count:32)
    private let key = "fixture-key-not-real"
    private func session() -> URLSession {
        let conf = URLSessionConfiguration.ephemeral
        conf.protocolClasses = [FishFixtureProtocol.self]
        return URLSession(configuration:conf)
    }
    private func body(_ plan: FishSpeechPlan) throws -> [String:Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with:XCTUnwrap(plan.request.httpBody)) as? [String:Any])
    }
    private func plan(_ dict: String = "", _ ver: String = "", model: String = "s3-pro-free", voice: String = "fixture-voice", text: String = "SP500上涨，XYZ100下跌。") throws -> FishSpeechPlan {
        try FishSpeechPlan.make(text:text,rawModel:model,voice:voice,key:key,dictionaryID:dict,versionID:ver)
    }

    func testNativeManagedReferenceExactlyMatchesOfficialSchemaAndOriginalText() throws {
        let request = try plan(dictA,verA)
        let value = try body(request)
        XCTAssertEqual(request.request.url?.absoluteString,"https://api.fish.audio/v1/tts")
        XCTAssertEqual(request.request.httpMethod,"POST")
        XCTAssertEqual(request.request.value(forHTTPHeaderField:"model"),"s3-pro-free")
        XCTAssertEqual(request.request.value(forHTTPHeaderField:"Authorization"),"Bearer "+key)
        XCTAssertEqual(value["text"] as? String,"SP500上涨，XYZ100下跌。")
        XCTAssertEqual(value["format"] as? String,"mp3")
        XCTAssertEqual(value["reference_id"] as? String,"fixture-voice")
        XCTAssertEqual(value["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verA]])
        XCTAssertEqual(Set(value.keys),Set(["text","format","reference_id","pronunciation_dictionary"]))
        XCTAssertFalse(request.cacheFilename.contains(dictA))
        XCTAssertFalse(request.cacheFilename.contains(verA))
        XCTAssertFalse(request.cacheFilename.contains(key))
    }

    func testOptionalDefaultPreservesOldWireBodyAndCacheIdentifier() throws {
        let p = try plan()
        let value = try body(p)
        XCTAssertNil(value["pronunciation_dictionary"])
        XCTAssertEqual(Set(value.keys),Set(["text","format","reference_id"]))
        let old = SHA256.hash(data:Data("s3-pro-free|fixture-voice|SP500上涨，XYZ100下跌。".utf8))
            .map{String(format:"%02x",$0)}.joined()+".mp3"
        XCTAssertEqual(p.cacheFilename,old)
        XCTAssertNil(try body(plan(voice:""))["reference_id"])
        XCTAssertNil(try FishDictionaryReference.parse(id:"  ",version:"\n"))
    }

    func testInvalidPartialLabelsURLsAndControlCharactersRefusedBeforeRequest() throws {
        let invalid: [(String,String)] = [
            (dictA,""),("",verA),(dictA,dictA),(dictA,dictA.uppercased()),(dictA,"latest"),(dictA,"V1"),("https://fish.audio/app/x",verA),
            (String(repeating:"x",count:32),verA),(dictA,verA+"\r\nheader"),(dictA,"1234"),
        ]
        for (id,version) in invalid {
            XCTAssertThrowsError(try plan(id,version)) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.dictionary) }
        }
        let trimmed = try plan(" "+dictA+"\n"," "+verA+" ")
        XCTAssertEqual(trimmed.dictionary,FishDictionaryReference(id:dictA,version:verA))
        XCTAssertThrowsError(try FishSpeechPlan.make(text:"x",rawModel:"s3-pro-free",voice:"",key:"a\r\nb")) {
            XCTAssertEqual($0 as? FishSpeechConfigurationError,.key)
        }
    }

    func testCacheIdentityChangesOnlyWithEffectiveInputsAndNeverReusesPreviousVersion() throws {
        let p = try plan(dictA,verA)
        XCTAssertEqual(p.cacheFilename,try plan(dictA,verA).cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan(dictA,verB).cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan(dictB,verA).cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan().cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan(dictA,verA,model:"s3-pro").cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan(dictA,verA,voice:"other").cacheFilename)
        XCTAssertNotEqual(p.cacheFilename,try plan(dictA,verA,text:"different").cacheFilename)
        // Legacy free remains exact and caches independently from S3.
        XCTAssertNotEqual(p.cacheFilename,try plan(dictA,verA,model:"s2.1-pro-free").cacheFilename)
        XCTAssertEqual(try plan(dictA,verA,model:"s2.1-pro-free").request.value(forHTTPHeaderField:"model"),"s2.1-pro-free")
        XCTAssertEqual(try body(plan(dictA,verA,model:"s2.1-pro-free"))["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verA]])
        let old=SHA256.hash(data:Data("s2.1-pro-free|fixture-voice|SP500上涨，XYZ100下跌。".utf8)).map{String(format:"%02x",$0)}.joined()+".mp3"
        XCTAssertEqual(try plan(model:"s2.1-pro-free").cacheFilename,old)
    }

    func testUnknownModelFailsNoDefaultPaidFallbackExplicitPaidChoicesRemain() throws {
        for model in ["","s3-pro-fre","S3-PRO-FREE","test","s2.1-pro-freeX","s3-pro\r\nX"] {
            XCTAssertThrowsError(try plan(model:model)) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.model) }
        }
        for model in ["s3-pro","s2.1-pro","s2-pro","drama-3"] {
            XCTAssertEqual(try plan(model:model).effectiveModel,model)
        }
        XCTAssertEqual(FishModelPolicy.freeProbeModels,["s2.1-pro-free","s3-pro-free"])
        XCTAssertEqual(FishModelPolicy.defaultModel,"s2.1-pro-free")
        let retired = ISO8601DateFormatter().date(from:"2027-01-02T00:00:00Z")!
        XCTAssertThrowsError(try FishModelPolicy.effective("s1",now:retired)) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.retiredModel) }
    }

    func testActualURLSessionSyntheticHTTPResponseSingleCallNoAutomaticRetry() async throws {
        let transport = session(); defer { transport.invalidateAndCancel() }
        let p = try plan(dictA,verA)
        FishFixtureProtocol.reset()
        let ok = await p.audio(using:transport)
        XCTAssertNotNil(ok)
        XCTAssertEqual(FishFixtureProtocol.calls.count,1)
        XCTAssertEqual(FishFixtureProtocol.calls.first?.value(forHTTPHeaderField:"model"),"s3-pro-free")
        for status in [401,402,429,500] {
            FishFixtureProtocol.reset(status:status)
            let failed = await p.audio(using:transport)
            XCTAssertNil(failed)
            XCTAssertEqual(FishFixtureProtocol.calls.count,1)
        }
        FishFixtureProtocol.reset(audio:Data())
        let empty = await p.audio(using:transport)
        XCTAssertNil(empty)
        XCTAssertEqual(FishFixtureProtocol.calls.count,1)
    }

    func testFishDiagnosticCategoriesAndNoSecretOrExtraHTTP() async throws {
        let transport=session(); defer { transport.invalidateAndCancel() }
        let p=try plan(dictA,verA)
        let forbidden=[key,"fixture-voice",dictA,verA,"SP500上涨，XYZ100下跌。","fixture-private-response","api.fish.audio"]
        func safe(_ d:FishSpeechDiagnostic) {
            for value in forbidden { XCTAssertFalse(d.safeLine.contains(value)) }
            XCTAssertNotNil(d.elapsedMs)
        }
        FishFixtureProtocol.reset()
        let success=await p.fetch(using:transport)
        XCTAssertNotNil(success.data); XCTAssertEqual(success.diagnostic.kind,.playable); XCTAssertTrue(success.diagnostic.bodyComplete)
        XCTAssertEqual(FishFixtureProtocol.calls.count,1); safe(success.diagnostic)
        for status in [401,402,403,429,500,503,302,304,307] {
            FishFixtureProtocol.reset(status:status,audio:Data("fixture-private-response".utf8),mime:"application/json")
            let r=await p.fetch(using:transport)
            XCTAssertNil(r.data); XCTAssertEqual(r.diagnostic.kind,[302,307].contains(status) ? .redirect : .httpStatus)
            XCTAssertEqual(r.diagnostic.httpStatus,status); XCTAssertEqual(r.diagnostic.mime,.json)
            XCTAssertEqual(FishFixtureProtocol.calls.count,1); safe(r.diagnostic)
        }
        let badMedia:[(String,Data,FishDiagnosticKind,FishMIMEKind)] = [
            ("application/json",Data("fixture-private-response".utf8),.unsupportedMIME,.json),
            ("text/html",FishFixtureProtocol.validMP3,.unsupportedMIME,.html),
            ("application/fixture-private-response",FishFixtureProtocol.validMP3,.unsupportedMIME,.other),
            ("audio/mpeg",Data(),.invalidSize,.mp3),
            ("audio/mpeg",Data("fixture-private-response".utf8),.invalidFrame,.mp3),
            ("audio/mpeg",Data([0x49,0x44,0x33,3,0,0,0,0,0,0,0xff,0xfb,0x90,0x64]),.decodeFailed,.mp3)]
        for (mime,audio,expected,category) in badMedia {
            FishFixtureProtocol.reset(audio:audio,mime:mime)
            let r=await p.fetch(using:transport)
            XCTAssertNil(r.data); XCTAssertEqual(r.diagnostic.kind,expected); XCTAssertEqual(r.diagnostic.mime,category)
            XCTAssertEqual(FishFixtureProtocol.calls.count,1); safe(r.diagnostic)
        }
        let errors:[(URLError.Code,FishDiagnosticKind)] = [(.timedOut,.timeout),(.cannotFindHost,.dns),(.networkConnectionLost,.connection),(.secureConnectionFailed,.tls),(.cancelled,.cancelled),(.unknown,.networkOther)]
        for (code,kind) in errors {
            let error=NSError(domain:NSURLErrorDomain,code:code.rawValue,userInfo:[NSLocalizedDescriptionKey:"fixture-private-response \(key)",NSURLErrorFailingURLStringErrorKey:"https://api.fish.audio/?secret=\(key)"])
            FishFixtureProtocol.reset(failure:error)
            let r=await p.fetch(using:transport)
            XCTAssertNil(r.data); XCTAssertEqual(r.diagnostic.kind,kind); XCTAssertFalse(r.diagnostic.bodyComplete)
            XCTAssertNil(r.diagnostic.httpStatus); XCTAssertNil(r.diagnostic.timing.responseMs)
            XCTAssertEqual(FishFixtureProtocol.calls.count,1); safe(r.diagnostic)
        }
        XCTAssertEqual(FishDiagnosticKind.network(CancellationError(),redirectDenied:false),.cancelled)
        XCTAssertTrue(FishSpeechDiagnostic(kind:.cacheDirectory).safeLine.contains("未发送 Fish 网络请求"))
        XCTAssertNil(FishNetworkTiming.milliseconds(from:Date(),to:nil))
        XCTAssertNil(FishNetworkTiming.milliseconds(from:Date(),to:Date(timeIntervalSince1970:0)))
    }

    @MainActor func testExplicitNoPlaySynthesisOneCallAndNoQueueCacheSettingsACK() async throws {
        let suite="NotiVoice.Fixture."+UUID().uuidString
        let defaults=try XCTUnwrap(UserDefaults(suiteName:suite));defer { defaults.removePersistentDomain(forName:suite) }
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:folder) }
        let transport=session();defer {transport.invalidateAndCancel()}
        let store=VoiceStore(sandboxRoot:folder,transport:transport,testSettings:defaults)
        store.fishKey=key;store.model="s2.1-pro-free";store.voice="first-fixture";store.voice2="second-fixture";store.defaultVoiceSlot=2
        store.dictionaryID=dictA;store.dictionaryVersionID=verA
        let db=try Persistence(path:folder.appendingPathComponent("notivoice.sqlite").path);defer {db.close()}
        let message=IncomingMessage(seq:1,id:"fixture-no-play",title:"Fixture",content:"fixture",text:"fixture",priority:"normal",voiceSlot:2,createdAt:"2026-12-30T00:00:00Z")
        _ = try db.storePageAndAcks([message],newCursor:1,acks:[("fixture-no-play","received","fixture-event")],deviceId:"fixture-device",silent:false)
        let beforeJobs=try db.dueJobs().map(\.messageId),beforeAcks=try db.pendingAckCount(),beforeHistory=try db.recentHistory().count
        let cache=folder.appendingPathComponent("audio-cache",isDirectory:true),sentinel=cache.appendingPathComponent("sentinel.mp3")
        try FishFixtureProtocol.validMP3.write(to:sentinel)
        let beforeCache=try FileManager.default.contentsOfDirectory(atPath:cache.path)
        FishFixtureProtocol.reset(delay:0.12)
        let task=Task { await store.testSynthesisOnly() }
        for _ in 0..<100 { if store.testingSynthesis {break};try await Task.sleep(nanoseconds:1_000_000) }
        XCTAssertTrue(store.testingSynthesis)
        await store.testSynthesisOnly() // concurrent duplicate click ignored
        await task.value
        XCTAssertEqual(FishFixtureProtocol.calls.count,1); XCTAssertFalse(store.testingSynthesis); XCTAssertFalse(store.speaking)
        let request=try XCTUnwrap(FishFixtureProtocol.calls.first)
        XCTAssertEqual(request.value(forHTTPHeaderField:"model"),"s2.1-pro-free")
        let payload=try XCTUnwrap(JSONSerialization.jsonObject(with:XCTUnwrap(request.httpBody)) as? [String:Any])
        XCTAssertEqual(payload["text"] as? String,VoiceStore.synthesisProbeText)
        XCTAssertEqual(payload["reference_id"] as? String,"second-fixture")
        XCTAssertEqual(payload["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verA]])
        XCTAssertEqual(store.synthesisDiagnostic?.kind,.playable); XCTAssertNotNil(store.synthesisDiagnostic?.firstBodyMs)
        XCTAssertTrue(store.synthesisTestStatus.contains("未播放")); XCTAssertFalse(store.synthesisTestStatus.contains(key))
        XCTAssertEqual(try db.dueJobs().map(\.messageId),beforeJobs); XCTAssertEqual(try db.pendingAckCount(),beforeAcks)
        XCTAssertEqual(try db.recentHistory().count,beforeHistory); XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:cache.path),beforeCache)
        XCTAssertEqual(try Data(contentsOf:sentinel),FishFixtureProtocol.validMP3)
        XCTAssertNil(defaults.object(forKey:"model")); XCTAssertNil(defaults.object(forKey:FishDictionaryReference.defaultsKey)); XCTAssertEqual(store.model,"s2.1-pro-free")
        let log=try String(contentsOf:folder.appendingPathComponent("diagnostic.log"),encoding:.utf8)
        for secret in [key,dictA,verA,"second-fixture",VoiceStore.synthesisProbeText] {XCTAssertFalse(log.contains(secret))}
        FishFixtureProtocol.reset();store.model="s3-pro-free";await store.testSynthesisOnly()
        XCTAssertEqual(FishFixtureProtocol.calls.count,1);XCTAssertEqual(FishFixtureProtocol.calls.first?.value(forHTTPHeaderField:"model"),"s3-pro-free");XCTAssertEqual(store.synthesisDiagnostic?.freeScope,.matched)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:cache.path),beforeCache);XCTAssertEqual(try db.pendingAckCount(),beforeAcks)
        FishFixtureProtocol.reset();store.model="s3-pro";await store.testSynthesisOnly();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty);XCTAssertEqual(store.model,"s3-pro")
        store.model="s2.1-pro-free";store.dictionaryVersionID="";await store.testSynthesisOnly();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty)
        store.dictionaryVersionID=verA;store.voice2="bad|voice";await store.testSynthesisOnly();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty)
        store.voice2="second-fixture";store.fishKey="";await store.testSynthesisOnly();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty)
    }

    func testLoopbackRealTTFBFirstBodyAndRedirectIfFixtureProvided() async throws {
        guard let raw=ProcessInfo.processInfo.environment["NV_FISH_DIAG_LOOPBACK"],
              let url=URL(string:raw),url.scheme=="http",url.host=="127.0.0.1",url.port != nil,url.path.isEmpty,url.query==nil,url.user==nil,url.password==nil else {
            throw XCTSkip("local-only Fish timing fixture not configured")
        }
        let conf=URLSessionConfiguration.ephemeral;conf.connectionProxyDictionary=[:]
        let transport=URLSession(configuration:conf);defer {transport.invalidateAndCancel()}
        func local(_ path:String, model:String="s3-pro-free")->FishSpeechPlan {
            var req=URLRequest(url:url.appendingPathComponent(path),timeoutInterval:3);req.httpMethod="POST";req.httpBody=Data("fixture".utf8);req.setValue(model,forHTTPHeaderField:"model")
            return FishSpeechPlan(request:req,cacheFilename:"fixture.mp3",dictionary:nil,effectiveModel:model)
        }
        let measured=await local("timed").fetch(using:transport,observeFirstBody:true)
        XCTAssertEqual(measured.diagnostic.kind,.playable); XCTAssertNotNil(measured.data)
        XCTAssertTrue(measured.diagnostic.bodyComplete)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(measured.diagnostic.timing.ttfbMs),100)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(measured.diagnostic.firstBodyMs),100)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(measured.diagnostic.timing.responseMs),150)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(measured.diagnostic.elapsedMs),300)
        XCTAssertEqual(measured.diagnostic.freeScope,.matched)
        print("LOCAL_TIMING_NEW \(measured.diagnostic.safeLine)")
        let old=await local("timed-old",model:"s2.1-pro-free").fetch(using:transport,observeFirstBody:true)
        XCTAssertEqual(old.diagnostic.kind,.playable);XCTAssertEqual(old.diagnostic.freeScope,.matched);XCTAssertNotNil(old.data)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(old.diagnostic.firstBodyMs),100)
        print("LOCAL_TIMING_OLD \(old.diagnostic.safeLine)")
        let redirect=await local("redirect").fetch(using:transport,observeFirstBody:true)
        XCTAssertNil(redirect.data);XCTAssertEqual(redirect.diagnostic.kind,.redirect)
        XCTAssertEqual(redirect.diagnostic.httpStatus,307)
    }

    @MainActor func testActualVoiceStoreSaveReloadRejectPartialAndClearWithoutTouchingUserSettings() throws {
        let suite = "NotiVoice.Fixture."+UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName:suite))
        defer { defaults.removePersistentDomain(forName:suite) }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:folder)}
        let store = VoiceStore(sandboxRoot:folder,testSettings:defaults)
        store.scheduleOn = false
        XCTAssertEqual(store.model,"s2.1-pro-free")
        store.model = "s2.1-pro-free"
        store.dictionaryID = dictA; store.dictionaryVersionID = verA
        store.save()
        XCTAssertEqual(store.saveFeedback,"设置已保存 ✓")
        XCTAssertEqual(defaults.string(forKey:"model"),"s2.1-pro-free")
        XCTAssertEqual(defaults.stringArray(forKey:FishDictionaryReference.defaultsKey),[dictA,verA])
        // A malformed draft cannot overwrite a valid committed pair or paid/free choice.
        store.dictionaryVersionID = ""; store.model = "s3-pro"
        store.save()
        XCTAssertNotEqual(store.saveFeedback,"设置已保存 ✓")
        XCTAssertEqual(defaults.string(forKey:"model"),"s2.1-pro-free")
        XCTAssertEqual(defaults.stringArray(forKey:FishDictionaryReference.defaultsKey),[dictA,verA])
        store.model="s2.1-pro-free"; store.dictionaryVersionID=verB
        store.voice="fixture|invalid"; store.save()
        XCTAssertTrue(store.saveFeedback.contains("音色 ID"))
        XCTAssertEqual(defaults.stringArray(forKey:FishDictionaryReference.defaultsKey),[dictA,verA])
        XCTAssertEqual(defaults.string(forKey:"voice"),"")
        store.voice="fixture-valid"; store.save()
        XCTAssertEqual(defaults.stringArray(forKey:FishDictionaryReference.defaultsKey),[dictA,verB])
        let other = VoiceStore(sandboxRoot:folder,testSettings:defaults)
        XCTAssertEqual(other.dictionaryID,dictA)
        XCTAssertEqual(other.dictionaryVersionID,verB)
        XCTAssertEqual(other.model,"s2.1-pro-free")
        other.dictionaryID=""; other.dictionaryVersionID=""; other.scheduleOn=false; other.save()
        XCTAssertNil(defaults.object(forKey:FishDictionaryReference.defaultsKey))
        let reopened = VoiceStore(sandboxRoot:folder,testSettings:defaults)
        XCTAssertEqual(reopened.dictionaryID,""); XCTAssertEqual(reopened.dictionaryVersionID,"")
    }

    @MainActor func testActualPreviewEntryUsesUnsavedPairAndAudioCoordinatorSharedPlanNoNetwork() async throws {
        let suite = "NotiVoice.Fixture."+UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName:suite))
        defer {defaults.removePersistentDomain(forName:suite)}
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:folder)}
        let invoked = expectation(description:"actual preview callback")
        var captured: FishSpeechPlan?
        let store = VoiceStore(sandboxRoot:folder,testSettings:defaults,testPreviewPlayer:{ text,slot,sample in
            captured = try? AudioCoordinator.shared.fishPlan(text:text,slot:slot,sample:sample)
            invoked.fulfill()
            return captured != nil
        })
        store.fishKey=key; store.model="s3-pro-free"
        store.voice="first-fixture"; store.voice2="second-fixture"
        store.dictionaryID=dictA; store.dictionaryVersionID=""
        store.testVoice(text:"SP500上涨",slot:2)
        XCTAssertFalse(store.speaking)
        XCTAssertNil(captured)
        store.dictionaryVersionID=verB
        store.voice2="invalid|reference"
        store.testVoice(text:"SP500上涨",slot:2)
        XCTAssertFalse(store.speaking); XCTAssertNil(captured)
        XCTAssertTrue(store.status.contains("音色 ID"))
        store.voice2="second-fixture"
        store.testVoice(text:"SP500上涨",slot:2)
        await fulfillment(of:[invoked],timeout:3)
        let request = try XCTUnwrap(captured)
        let value = try body(request)
        XCTAssertEqual(value["text"] as? String,"SP500上涨")
        XCTAssertEqual(value["reference_id"] as? String,"second-fixture")
        XCTAssertEqual(value["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verB]])
        XCTAssertNil(defaults.object(forKey:FishDictionaryReference.defaultsKey)) // unsaved draft remains unsaved
    }

    @MainActor func testAutomaticAndSamplePlanSameWireContractButClearedPreviewDoesNotUseSavedDictionary() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let coordinator = AudioCoordinator.shared
        defer { coordinator.configure(volume:0,pauseOtherAudio:false,fishKey:"",model:"s3-pro-free",resolveVoiceID:{_ in ""},cacheDirPath:folder.path) }
        coordinator.configure(volume:0,pauseOtherAudio:false,fishKey:key,model:"s2.1-pro-free",
            dictionaryID:dictA,dictionaryVersionID:verA,resolveVoiceID:{_ in "fixture-voice"},cacheDirPath:folder.path)
        let auto = try XCTUnwrap(coordinator.fishPlan(text:"same",slot:1))
        let draft = VoiceSample(key:key,model:"s2.1-pro-free",voices:["fixture-voice","",""],speed:1,volume:0,
            dictionaryID:dictA,dictionaryVersionID:verA)
        let preview = try XCTUnwrap(coordinator.fishPlan(text:"same",slot:1,sample:draft))
        XCTAssertEqual(auto.cacheFilename,preview.cacheFilename)
        XCTAssertEqual(try body(auto) as NSDictionary,try body(preview) as NSDictionary)
        var cleared=draft; cleared.dictionaryID="";cleared.dictionaryVersionID=""
        let clean=try XCTUnwrap(coordinator.fishPlan(text:"same",slot:1,sample:cleared))
        XCTAssertNil(try body(clean)["pronunciation_dictionary"])
        XCTAssertNotEqual(clean.cacheFilename,auto.cacheFilename)
        let invalid=VoiceSample(key:key,model:"s3-pro-fre",voices:draft.voices,speed:1,volume:0,dictionaryID:dictA,dictionaryVersionID:verA)
        XCTAssertThrowsError(try coordinator.fishPlan(text:"same",slot:1,sample:invalid))
    }

    @MainActor func testDetectOnlyCurrentExplicitFreeModelAndPreserveOtherDetection() async throws {
        let suite="NotiVoice.Fixture."+UUID().uuidString
        let defaults=try XCTUnwrap(UserDefaults(suiteName:suite));defer {defaults.removePersistentDomain(forName:suite)}
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString);defer {try? FileManager.default.removeItem(at:folder)}
        let transport=session();defer {transport.invalidateAndCancel()}
        defaults.set(["s3-pro-free"],forKey:"detectedModelIDs") // RC4 unverified scope cache
        let store=VoiceStore(sandboxRoot:folder,transport:transport,testSettings:defaults)
        XCTAssertTrue(store.detectedModels.isEmpty);XCTAssertTrue(store.modelDetectStatus.contains("未核免费作用域"))
        store.fishKey=key;store.model="s3-pro";store.dictionaryID=dictA;store.dictionaryVersionID=verA;store.voice="fixture-voice"
        FishFixtureProtocol.reset();await store.detectModels();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty);XCTAssertEqual(store.model,"s3-pro")
        store.model="bad";FishFixtureProtocol.reset();await store.detectModels();XCTAssertTrue(FishFixtureProtocol.calls.isEmpty)
        for model in ["s2.1-pro-free","s3-pro-free"] {
            store.model=model;FishFixtureProtocol.reset();await store.detectModels()
            XCTAssertEqual(FishFixtureProtocol.calls.count,1);let sent=try XCTUnwrap(FishFixtureProtocol.calls.first)
            XCTAssertEqual(sent.value(forHTTPHeaderField:"model"),model)
            let value=try XCTUnwrap(JSONSerialization.jsonObject(with:XCTUnwrap(sent.httpBody)) as? [String:Any])
            XCTAssertEqual(value["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verA]])
            XCTAssertEqual(value["reference_id"] as? String,"fixture-voice")
            XCTAssertTrue(store.detectedModels.contains(where:{$0.id==model}));XCTAssertEqual(store.model,model)
        }
        XCTAssertEqual(defaults.stringArray(forKey:FishModelPolicy.detectedScopeKey),["s2.1-pro-free","s3-pro-free"])
        XCTAssertEqual(defaults.stringArray(forKey:"detectedModelIDs"),["s3-pro-free"]) // unchanged old cache
        store.model="s2.1-pro-free"
        for (mime,data) in [("application/json",Data("{\"error\":1}".utf8)),("audio/mpeg",Data("{\"error\":1}".utf8)),("audio/mpeg",Data([0x49,0x44,0x33,3,0,0,0,0,0,0,0xff,0xfb,0x90,0x64])),("application/json",FishFixtureProtocol.validMP3)] {
            FishFixtureProtocol.reset(audio:data,mime:mime);await store.detectModels();XCTAssertEqual(FishFixtureProtocol.calls.count,1)
            XCTAssertEqual(store.detectedModels.map{$0.id},["s3-pro-free"]);XCTAssertTrue(store.modelDetectStatus.contains("不是可解码 MP3"))
        }
        FishFixtureProtocol.reset(scope:"tts:s3-pro-free");await store.detectModels();XCTAssertEqual(FishFixtureProtocol.calls.count,1)
        XCTAssertEqual(store.detectedModels.map{$0.id},["s3-pro-free"]);XCTAssertTrue(store.modelDetectStatus.contains("作用域未核实"))
        FishFixtureProtocol.reset(status:429);await store.detectModels();XCTAssertEqual(FishFixtureProtocol.calls.count,1)
        XCTAssertEqual(defaults.stringArray(forKey:FishModelPolicy.detectedScopeKey),["s3-pro-free"])
    }

    func testExactFreeScopeMissingGenericWrongAndUnknownNeverRetryOrUseAudio() async throws {
        let transport=session();defer {transport.invalidateAndCancel()}
        for model in ["s2.1-pro-free","s3-pro-free"] {
            let p=try plan(dictA,verA,model:model)
            let other=model=="s2.1-pro-free" ? "s3-pro-free" : "s2.1-pro-free"
            for (scope,evidence) in [(nil,FishFreeScopeEvidence.missing),("tts",.generic),("tts:"+other,.mismatch),("tts:s3-pro",.mismatch),("tts:"+model+", tts:s3-pro",.mismatch),("fixture-secret-scope",.mismatch)] {
                FishFixtureProtocol.reset(scope:scope);let r=await p.fetch(using:transport)
                XCTAssertNil(r.data);XCTAssertEqual(r.diagnostic.kind,.freeScopeUnverified);XCTAssertEqual(r.diagnostic.freeScope,evidence)
                XCTAssertFalse(r.diagnostic.safeLine.contains("fixture-secret-scope"));XCTAssertEqual(FishFixtureProtocol.calls.count,1)
                XCTAssertEqual(FishFixtureProtocol.calls.first?.value(forHTTPHeaderField:"model"),model)
            }
            FishFixtureProtocol.reset(scope:"tts:"+model);let good=await p.fetch(using:transport,observeFirstBody:true)
            XCTAssertNotNil(good.data);XCTAssertEqual(good.diagnostic.kind,.playable);XCTAssertEqual(good.diagnostic.freeScope,.matched)
            XCTAssertTrue(good.diagnostic.safeLine.contains(model));XCTAssertEqual(FishFixtureProtocol.calls.count,1)
            for malformed in ["s3-pro",other,""] {
                var request=p.request;request.setValue(malformed.isEmpty ? nil : malformed,forHTTPHeaderField:"model")
                let forged=FishSpeechPlan(request:request,cacheFilename:p.cacheFilename,dictionary:p.dictionary,effectiveModel:model)
                FishFixtureProtocol.reset();let bad=await forged.fetch(using:transport);XCTAssertNil(bad.data);XCTAssertEqual(bad.diagnostic.kind,.invalidModel);XCTAssertTrue(FishFixtureProtocol.calls.isEmpty)
            }
        }
        let paid=try plan(model:"s3-pro");FishFixtureProtocol.reset(scope:"tts");let explicit=await paid.fetch(using:transport)
        XCTAssertNotNil(explicit.data);XCTAssertNil(explicit.diagnostic.freeScope);XCTAssertEqual(FishFixtureProtocol.calls.count,1)
    }

    @MainActor func testModelOnlySavePreservesExistingSettingsDictionaryVoicesAndInMemoryKey() throws {
        let suite="NotiVoice.Fixture."+UUID().uuidString,defaults=try XCTUnwrap(UserDefaults(suiteName:suite))
        defer {defaults.removePersistentDomain(forName:suite)}
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString);defer {try? FileManager.default.removeItem(at:folder)}
        defaults.set("s3-pro-free",forKey:"model");defaults.set("voice-1",forKey:"voice");defaults.set("voice-2",forKey:"voice2");defaults.set("voice-3",forKey:"voice3")
        defaults.set([dictA,verA],forKey:FishDictionaryReference.defaultsKey);defaults.set(17,forKey:"interval");defaults.set(true,forKey:"scheduleOn")
        let store=VoiceStore(sandboxRoot:folder,testSettings:defaults);XCTAssertEqual(store.model,"s3-pro-free")
        let coordinator=AudioCoordinator.shared
        defer {coordinator.configure(volume:0,pauseOtherAudio:false,fishKey:"",model:FishModelPolicy.defaultModel,resolveVoiceID:{_ in ""},cacheDirPath:folder.path)}
        coordinator.configure(volume:0.7,speed:1.2,pauseOtherAudio:false,fishKey:key,model:"s3-pro-free",dictionaryID:dictA,dictionaryVersionID:verA,resolveVoiceID:{"voice-\($0)"},cacheDirPath:folder.path)
        // Unsaved drafts must not be committed by model-only operation.
        store.fishKey="unsaved-fixture-key";store.voice2="unsaved-voice";store.dictionaryVersionID=verB;store.interval=60
        let before=try XCTUnwrap(defaults.persistentDomain(forName:suite))
        store.model="s2.1-pro-free";store.saveSelectedFreeModelOnly()
        XCTAssertTrue(store.saveFeedback.contains("已保存所选免费模型"))
        var expected=before;expected["model"]="s2.1-pro-free"
        XCTAssertEqual(NSDictionary(dictionary:try XCTUnwrap(defaults.persistentDomain(forName:suite))),NSDictionary(dictionary:expected))
        let p=try XCTUnwrap(coordinator.fishPlan(text:"SP500上涨",slot:2));XCTAssertEqual(p.effectiveModel,"s2.1-pro-free")
        XCTAssertEqual(p.request.value(forHTTPHeaderField:"Authorization"),"Bearer "+key)
        let actual=try body(p);XCTAssertEqual(actual["reference_id"] as? String,"voice-2");XCTAssertEqual(actual["pronunciation_dictionary"] as? [[String:String]],[["id":dictA,"version":verA]])
        store.model="s3-pro";store.saveSelectedFreeModelOnly();XCTAssertEqual(defaults.string(forKey:"model"),"s2.1-pro-free")
        store.model="s3-pro-free";store.saveSelectedFreeModelOnly();XCTAssertEqual(defaults.string(forKey:"model"),"s3-pro-free")
        XCTAssertEqual(try XCTUnwrap(coordinator.fishPlan(text:"SP500上涨",slot:3)).effectiveModel,"s3-pro-free")
        let reopened=VoiceStore(sandboxRoot:folder,testSettings:defaults);XCTAssertEqual(reopened.model,"s3-pro-free");XCTAssertEqual(reopened.dictionaryVersionID,verA);XCTAssertEqual(reopened.voice2,"voice-2")
    }

    @MainActor func testPronunciationSettingsActualSwiftUIViewRendersWithoutLaunchingClient() throws {
        let suite = "NotiVoice.Fixture."+UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName:suite))
        defer { defaults.removePersistentDomain(forName:suite) }
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:folder) }
        let store=VoiceStore(sandboxRoot:folder,testSettings:defaults)
        let content=PronunciationPreference(store:store)
            .padding(20).frame(width:570,alignment:.leading)
            .background(Color(nsColor:.windowBackgroundColor))
        // SwiftUI ImageRenderer does not render native NSView-backed TextFields.
        // Render a real NSHostingView offscreen with no ordered/displayed window.
        let host=NSHostingView(rootView:content)
        host.layoutSubtreeIfNeeded()
        let size=host.fittingSize
        XCTAssertEqual(size.width,570,accuracy:1)
        XCTAssertGreaterThan(size.height,100)
        host.frame=NSRect(origin:.zero,size:size)
        host.layoutSubtreeIfNeeded()
        let bitmap=try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in:host.bounds))
        host.cacheDisplay(in:host.bounds,to:bitmap)
        if let path=ProcessInfo.processInfo.environment["NV_UI_FIXTURE_DIR"] {
            let target=URL(fileURLWithPath:path,isDirectory:true)
            let data=try XCTUnwrap(bitmap.representation(using:.png,properties:[:]))
            try data.write(to:target.appendingPathComponent("pronunciation-settings-fixture.png"),options:.atomic)
        }
    }

    func testMP3ResponseValidationUsesMimeHeaderAndDecoderWithoutPlayback() async throws {
        let url = URL(string:"https://api.fish.audio/v1/tts")!
        func response(_ mime:String, status:Int = 200) -> HTTPURLResponse {
            HTTPURLResponse(url:url,statusCode:status,httpVersion:"HTTP/1.1",headerFields:["Content-Type":mime])!
        }
        let good=FishFixtureProtocol.validMP3
        XCTAssertTrue(FishMP3Response.isPlayable(good,response:response("audio/mpeg")))
        XCTAssertTrue(FishMP3Response.isPlayable(good,response:response("Audio/MPEG; charset=binary")))
        XCTAssertFalse(FishMP3Response.isPlayable(good,response:response("application/json")))
        XCTAssertFalse(FishMP3Response.isPlayable(good,response:response("audio/mpeg",status:429)))
        for bad in [Data(), Data("{\"message\":\"error\"}".utf8),Data([0xff,0xfb,0x90,0x64,0,0,0,0]),
                    Data([0x49,0x44,0x33,3,0,0,0,0,0,0]), Data([0x49,0x44,0x33,3,0,0,127,127,127,127]),
                    Data(repeating:0xff,count:16*1024*1024+1)] {
            XCTAssertFalse(FishMP3Response.isPlayable(bad,response:response("audio/mpeg")))
        }
        let transport=session();defer{transport.invalidateAndCancel()}
        let request=try plan()
        FishFixtureProtocol.reset(audio:Data("{\"error\":true}".utf8),mime:"audio/mpeg")
        let invalid=await request.audio(using:transport)
        XCTAssertNil(invalid)
        XCTAssertEqual(FishFixtureProtocol.calls.count,1)
    }

    func testLegacyCacheDelimiterCollisionRejectedBeforeRequestAndNormalKeyUnchanged() throws {
        // These two legacy byte strings are exactly equal; reject the unsafe voice ID
        // before encoding/cache lookup, preserving legitimate historical keys.
        let good=try plan(voice:"voiceA",text:"voiceB|Text")
        let oldCollision=SHA256.hash(data:Data("s3-pro-free|voiceA|voiceB|Text".utf8)).map{String(format:"%02x",$0)}.joined()+".mp3"
        XCTAssertEqual(good.cacheFilename,oldCollision)
        XCTAssertThrowsError(try plan(voice:"voiceA|voiceB",text:"Text")) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.voice) }
        XCTAssertThrowsError(try plan(dictA,verA,voice:"voiceA|voiceB",text:"Text")) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.voice) }
        XCTAssertThrowsError(try plan(voice:"bad\nvoice")) { XCTAssertEqual($0 as? FishSpeechConfigurationError,.voice) }
        XCTAssertEqual(try plan(voice:"  voiceA  ",text:"voiceB|Text").cacheFilename,good.cacheFilename)
        XCTAssertEqual(try plan(voice:"",text:"voiceA|voiceB|Text").request.value(forHTTPHeaderField:"model"),"s3-pro-free")
    }

}
