import XCTest
@testable import NotiVoice

final class DeviceConnectionTests: XCTestCase {
    func testWorkspaceAddress() {
        XCTAssertNil(DeviceTransport.origin(" Example.com/ "))
        XCTAssertEqual(DeviceTransport.origin("https://example.com:8443"), "https://example.com:8443")
        XCTAssertEqual(DeviceTransport.origin("http://127.0.0.1:3418/"),"http://127.0.0.1:3418")
        XCTAssertNil(DeviceTransport.origin("127.0.0.1:3418"))
        XCTAssertEqual(DeviceTransport.origin("http://localhost:3418/"),"http://localhost:3418")
        XCTAssertEqual(DeviceTransport.origin("http://127.0.0.1:443/"),"http://127.0.0.1:443")
        for bad in ["http://127.0.0.1:3418/h/demo", "http://127.0.0.1.example.org", "http://127.0.0.1@other.invalid", "http://192.168.1.1", "http://example.com", "https://x@y.com", "https://example.com/api", "https://example.com?a=1", "https://example.com#b", ""] {
            XCTAssertNil(DeviceTransport.origin(bad))
        }
    }

    func testOnlyAcceptsExactDeviceLinks() {
        let ticket = String(repeating:"A_-0",count:8)
        let good = "notivoice://connect?origin=https%3A%2F%2Fexample.invalid%3A8443&ticket=" + ticket
        let local = "notivoice://connect?ticket=" + ticket + "&origin=http%3A%2F%2F127.0.0.1%3A3418"
        XCTAssertEqual(URL(string:good).flatMap(ConnectionInvite.init)?.origin,"https://example.invalid:8443")
        XCTAssertEqual(URL(string:local).flatMap(ConnectionInvite.init)?.origin,"http://127.0.0.1:3418")
        for bad in [good+"A",good+"&extra=1",good+"&origin=test",good+"#x",good.replacingOccurrences(of:"https",with:"http"),good.replacingOccurrences(of:"connect?",with:"connect/path?"),good.replacingOccurrences(of:"connect?",with:"other?"),good.replacingOccurrences(of:"notivoice",with:"https"),good.replacingOccurrences(of:"%3A8443",with:"%2Fbad"),local.replacingOccurrences(of:"127.0.0.1",with:"127.0.0.1.example.org")] {
            XCTAssertNil(URL(string:bad).flatMap(ConnectionInvite.init))
        }
    }

    func testIndependentQueuesAndBaselines() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:root) }
        let a = DeviceProfile(base:"https://one.invalid",id:UUID().uuidString,token:"nv_device_"+String(repeating:"a",count:32))
        let b = DeviceProfile(base:"https://two.invalid",id:UUID().uuidString,token:"nv_device_"+String(repeating:"b",count:32))
        let first = try a.prepare(in:root,cursor:42)
        let second = try b.prepare(in:root,cursor:0)
        XCTAssertEqual(try first.readCursor(),42)
        XCTAssertEqual(try first.ensureDeviceId(),a.id)
        XCTAssertEqual(try first.getState("bootstrapped"),"1")
        XCTAssertEqual(try second.getState("bootstrapped"),"1")
        XCTAssertEqual(try second.readCursor(),0)
        try first.enqueueAcks([(messageId:"m",status:"received",eventId:"e")], deviceId:a.id)
        XCTAssertTrue(try second.undeliveredAcks().isEmpty)
        XCTAssertEqual(try first.undeliveredAcks().count,1)
        XCTAssertThrowsError(try a.prepare(in:root,cursor:0))
    }
}

extension DeviceConnectionTests {
    func testMutedDeliveryAndReplayContent() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:root) }
        let db = try Persistence(path:root.appendingPathComponent("history.sqlite").path)
        defer { db.close() }
        let item = IncomingMessage(seq:1,id:"a",title:"Test",content:"English",text:"中文",priority:"normal",voiceSlot:3,createdAt:"2026-01-01T00:00:00Z")
        _ = try db.storePageAndAcks([item],newCursor:1,acks:[("a","received","evt")],deviceId:"device",silent:true)
        XCTAssertEqual(try db.readCursor(),1)
        XCTAssertEqual(try db.pendingAckCount(),1)
        XCTAssertTrue(try db.dueJobs().isEmpty)
        let normal = IncomingMessage(seq:2,id:"b",title:"Test",content:"English",text:"中文",priority:"normal",voiceSlot:3,createdAt:"2026-01-01T00:00:00Z")
        _ = try db.storePage([normal],newCursor:2)
        XCTAssertEqual(try db.dueJobs().first?.text,"中文")
        try db.insertHistory(id:"try1",messageId:"b",action:"auto",engine:"system",result:"失败",text:"中文")
        try db.insertHistory(id:"try2",messageId:"b",action:"auto",engine:"system",result:"成功",text:"中文")
        XCTAssertEqual(try db.recentHistory().count,3)
        XCTAssertEqual(try db.recentHistory().first?["slot"] as? Int,3)
        try db.markPlaying("b")
        try db.markFailed("b",error:"offline",threshold:3)
        try db.silenceQueued()
        XCTAssertTrue(try db.jobs(in:["retry_wait"]).isEmpty)
        XCTAssertTrue(try db.dueJobs().isEmpty)
    }
    func testQuietModeAndTimeValidation() {
        XCTAssertTrue(PlaybackPolicy.quiet(muted:true,follow:false))
        XCTAssertFalse(PlaybackPolicy.quiet(muted:false,follow:false))
        XCTAssertTrue(PlaybackPolicy.validTime("00:00"))
        XCTAssertTrue(PlaybackPolicy.validTime("23:59"))
        XCTAssertFalse(PlaybackPolicy.validTime("24:00"))
        XCTAssertFalse(PlaybackPolicy.validTime("09::15"))
    }
}

extension DeviceConnectionTests {
    func testPreviewAndCatchUp() throws {
        let sample=VoiceSample(key:"",model:"m",voices:["First","Second","  "],speed:1,volume:0.5)
        XCTAssertEqual(sample.voice(3),"First")
        XCTAssertEqual(sample.voice(2),"Second")
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:root) }
        let db=try Persistence(path:root.appendingPathComponent("db.sqlite").path)
        defer{db.close()}
        let rows=(1...2).map{IncomingMessage(seq:$0,id:String($0),title:"",content:"x",text:"X",priority:"normal",voiceSlot:1,createdAt:"")}
        _ = try db.storePageAndAcks(rows,newCursor:2,acks:[],deviceId:"mac",skipped:["1"])
        XCTAssertEqual(try db.dueJobs().map(\.messageId),["2"])
        XCTAssertEqual(try db.readCursor(),2)
    }
}
