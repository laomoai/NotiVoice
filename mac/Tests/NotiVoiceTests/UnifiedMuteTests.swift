import XCTest
@testable import NotiVoice
import Foundation

private final class MuteMockProtocol:URLProtocol {
    static let lock=NSLock()
    static var feed:[[String:Any]]=[]
    static var calls:[String]=[]
    static var id=UUID().uuidString
    static func reset(_ messages:[[String:Any]]) {lock.lock();defer{lock.unlock()};feed=messages;calls=[];id=UUID().uuidString}
    static func replace(_ messages:[[String:Any]]){lock.lock();defer{lock.unlock()};feed=messages}
    static func observed()->[String]{lock.lock();defer{lock.unlock()};return calls}
    override class func canInit(with request:URLRequest)->Bool {request.url?.host=="mute-fixture.invalid"}
    override class func canonicalRequest(for request:URLRequest)->URLRequest {request}
    override func startLoading() {
        let url=request.url!
        Self.lock.lock()
        Self.calls.append(url.path)
        var body:[String:Any]=["ok":true]
        if url.path=="/device/claim" {body=["id":Self.id,"token":"nv_device_"+String(repeating:"x",count:32),"cursor":0]}
        if url.path=="/api/notifications" {
            let after=Int(URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name=="after"})?.value ?? "0") ?? 0
            let remaining=Self.feed.filter{($0["seq"] as! Int)>after}
            let page=Array(remaining.prefix(2))
            body=["messages":page,"next_cursor":page.last?["seq"] as? Int ?? after,"has_more":remaining.count>page.count]
        }
        Self.lock.unlock()
        let data=try! JSONSerialization.data(withJSONObject:body)
        client?.urlProtocol(self,didReceive:HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"application/json"])!,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:data);client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading(){}
}
final class UnifiedMuteTests:XCTestCase {
    private func date(_ text:String)->Date {ISO8601DateFormatter().date(from:text)!}
    func testScheduleAndHolidays() {
        let c=DisplayClock(identifier:"Asia/Shanghai").calendar
        let book=HolidayBook.seed()
        let at=date("2027-01-01T01:15:00Z")
        XCTAssertNotNil(PlaybackPolicy.scheduledReason(at:at,scheduleOn:false,start:"08:30",end:"23:00",calendar:c,holidays:book,kinds:[.china]))
        // 1 Jan Beijing but 31 Dec New York: US calendar must not use Beijing day.
        XCTAssertNil(PlaybackPolicy.scheduledReason(at:at,scheduleOn:false,start:"08:30",end:"23:00",calendar:c,holidays:book,kinds:[.federalUS]))
        XCTAssertNotNil(PlaybackPolicy.scheduledReason(at:date("2027-01-01T05:00:00Z"),scheduleOn:false,start:"08:30",end:"23:00",calendar:c,holidays:book,kinds:[.federalUS]))
        XCTAssertNil(book.name(at:date("2027-01-31T04:00:00Z"),kind:.china)) // Makeup workday
        XCTAssertNotNil(book.name(at:date("2027-03-26T14:00:00Z"),kind:.nyse))
        XCTAssertNil(book.name(at:date("2027-03-26T14:00:00Z"),kind:.federalUS))
        XCTAssertNil(book.name(at:date("2027-11-26T16:00:00Z"),kind:.nyse)) // Early close != full holiday
        XCTAssertNil(book.name(at:date("2027-10-11T16:00:00Z"),kind:.nyse))
        XCTAssertNotNil(book.name(at:date("2027-10-11T16:00:00Z"),kind:.federalUS))
        XCTAssertTrue(PlaybackPolicy.inHours(enabled:true,start:"22:00",end:"06:00",at:date("2027-01-01T17:00:00Z"),calendar:c))
        XCTAssertFalse(PlaybackPolicy.inHours(enabled:true,start:"22:00",end:"06:00",at:date("2027-01-01T00:00:00Z"),calendar:c))
        XCTAssertTrue(PlaybackPolicy.inHours(enabled:true,start:"08:30",end:"23:00",at:date("2027-01-01T00:30:00Z"),calendar:c))
        XCTAssertFalse(PlaybackPolicy.inHours(enabled:true,start:"08:30",end:"23:00",at:date("2027-01-01T15:00:00Z"),calendar:c))
        XCTAssertTrue(PlaybackPolicy.inHours(enabled:true,start:"00:00",end:"00:00",at:at,calendar:c))
    }
    func testActualPublicCalendarFixtures() throws {
        let dir=URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("fixtures")
        let cn=try Data(contentsOf:dir.appendingPathComponent("china.json"))
        let cnYear=try XCTUnwrap(HolidayBook.parseChina(cn,year:2027,now:Date()))
        XCTAssertEqual(cnYear.days.count,29)
        XCTAssertNil(cnYear.days["2027-01-31"])
        XCTAssertNil(HolidayBook.parseChina(cn,year:2028,now:Date()))
        let us=try String(contentsOf:dir.appendingPathComponent("www.opm.gov.tmp"),encoding:.utf8)
        let year=try XCTUnwrap(HolidayBook.parseUS(us,year:2027,now:Date()))
        XCTAssertEqual(year.days.count,11)
        XCTAssertNotNil(year.days["2027-10-11"])
        let next=try XCTUnwrap(HolidayBook.parseUS(us,year:2028,now:Date()))
        XCTAssertNotNil(next.days["2027-12-31"])
        XCTAssertNil(HolidayBook.parseUS("bad",year:2027,now:Date()))
    }
    func testSilentTerminalPersistsHistoryAndNoAutomaticJobAfterRestart() throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let path=root.appendingPathComponent("db.sqlite").path
        let x=IncomingMessage(seq:1,id:"silent-1",title:"test",content:"text",text:"test",priority:"normal",voiceSlot:1,createdAt:"2027-01-01T00:00:00Z")
        let db=try Persistence(path:path)
        _=try db.storePageAndAcks([x],newCursor:1,acks:[("silent-1","received","a")],deviceId:"fixture",silent:true)
        XCTAssertEqual(try db.jobs(in:["silent"]).count,1)
        XCTAssertEqual(try db.recentHistory().first?["result"] as? String,"已静音 · 未播报")
        XCTAssertEqual(try db.undeliveredAcks().map(\.status),["received"])
        db.close()
        let reopened=try Persistence(path:path)
        _=try reopened.storePage([x],newCursor:1)
        XCTAssertTrue(try reopened.dueJobs().isEmpty)
        XCTAssertEqual(try reopened.recentHistory().count,1)
        XCTAssertEqual(try reopened.readCursor(),1)
    }
    @MainActor func testQuietContinuesPagingThenOnlyNewMessagePlays() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let config=URLSessionConfiguration.ephemeral
        config.protocolClasses=[MuteMockProtocol.self]
        let session=URLSession(configuration:config)
        defer{session.invalidateAndCancel()}
        func msg(_ seq:Int,_ time:String)->[String:Any]{["seq":seq,"id":"m\(seq)","text":"fixture \(seq)","created_at":time,"voice_slot":1]}
        let first=[msg(1,"2026-12-31T15:01:00Z"),msg(2,"2026-12-31T16:00:00Z"),msg(3,"2027-01-01T00:03:00Z")]
        MuteMockProtocol.reset(first)
        var now=date("2027-01-01T00:10:00Z"), calls:[String]=[]
        let store=VoiceStore(sandboxRoot:root,transport:session,testClock:{now},testAutomaticPlayer:{text,_ in calls.append(text);return true})
        store.enabled=true;store.scheduleOn=true;store.start="08:30";store.end="23:00";store.holidayChina=false
        let invite=try XCTUnwrap(ConnectionInvite(URL(string:"notivoice://connect?origin=https%3A%2F%2Fmute-fixture.invalid&ticket="+String(repeating:"x",count:32))!))
        let connected=await store.connect(invite);XCTAssertTrue(connected)
        await store.poll();await store.flushAcks()
        XCTAssertTrue(store.isQuiet);XCTAssertEqual(store.history.count,3);XCTAssertTrue(calls.isEmpty)
        XCTAssertEqual(store.history.filter{$0.result.contains("静音")}.count,3)
        XCTAssertEqual(MuteMockProtocol.observed().filter{$0=="/api/notifications"}.count,2)
        for _ in 0..<30 {if store.ackPending==0 {break};try await Task.sleep(nanoseconds:10_000_000)}
        XCTAssertEqual(store.ackPending,0)
        MuteMockProtocol.replace(first+[msg(4,"2027-01-01T00:20:00Z"),msg(5,"2027-01-01T00:40:00Z")])
        now=date("2027-01-01T00:41:00Z")
        await store.poll()
        for _ in 0..<100 {if calls.count==1 && store.history.count==5{break};try await Task.sleep(nanoseconds:10_000_000)}
        await store.flushAcks()
        XCTAssertFalse(store.isQuiet);XCTAssertEqual(calls,["fixture 5"])
        XCTAssertEqual(store.history.filter{$0.result.contains("静音")}.count,4)
        XCTAssertEqual(store.history.filter{$0.result.hasPrefix("已播放")}.count,1)
    }
}
