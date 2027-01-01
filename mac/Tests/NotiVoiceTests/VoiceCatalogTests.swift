import XCTest
@testable import NotiVoice
import Foundation

private final class CatalogMockProtocol: URLProtocol {
    static let lock=NSLock()
    static var feed:[[String:Any]]=[]
    static var calls:[(String,String?)]=[]
    static var id=UUID().uuidString
    static func reset(_ messages:[[String:Any]]){lock.lock();defer{lock.unlock()};feed=messages;calls=[];id=UUID().uuidString}
    static func replace(_ messages:[[String:Any]]){lock.lock();defer{lock.unlock()};feed=messages}
    static func observed()->[(String,String?)]{lock.lock();defer{lock.unlock()};return calls}
    override class func canInit(with request:URLRequest)->Bool {request.url?.host=="catalog-fixture.invalid"}
    override class func canonicalRequest(for request:URLRequest)->URLRequest { request }
    override func startLoading(){
        let url=request.url!
        Self.lock.lock()
        Self.calls.append((url.path,request.value(forHTTPHeaderField:"X-NotiVoice-Voice-Catalog")))
        var body:[String:Any]=["ok":true]
        if url.path=="/device/claim"{body=["id":Self.id,"token":"nv_device_"+String(repeating:"x",count:32),"cursor":0]}
        if url.path=="/api/notifications"{
            let after=Int(URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name=="after"})?.value ?? "0") ?? 0
            let entries=(1...4).map{["slot":$0,"name":"fixture \($0)","available":true] as [String:Any]}
            let page=Self.feed.filter{($0["seq"] as! Int)>after}
            body=["messages":page,"next_cursor":page.last?["seq"] as? Int ?? after,"has_more":false,
                  "voice_catalog":["revision":2,"mode":"catalog","default_slot":3,"entries":entries]]
        }
        Self.lock.unlock()
        let bytes=try! JSONSerialization.data(withJSONObject:body)
        client?.urlProtocol(self,didReceive:HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"application/json"])!,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:bytes);client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading(){}
}
final class VoiceCatalogTests:XCTestCase {
    func testStrictReferenceAndAnnouncement(){
        let legacy=["old1","old2","  "]
        XCTAssertEqual(VoiceCatalog.reference(3,legacy:legacy,extra:[:]),"old1")
        XCTAssertEqual(VoiceCatalog.reference(4,legacy:legacy,extra:[:]),"")
        XCTAssertEqual(VoiceCatalog.reference(4,legacy:legacy,extra:[4:"exact"]), "exact")
        XCTAssertEqual(VoiceCatalog.reference(33,legacy:legacy,extra:[:]),"")
        let entries=(1...4).map{VoiceCatalog.Entry(slot:$0,name:"音色 \($0)",available:true)}
        let catalog=VoiceCatalog(revision:2,default_slot:2,mode:"catalog",entries:entries)
        XCTAssertTrue(catalog.valid)
        XCTAssertFalse(VoiceCatalog(revision:2,default_slot:4,mode:"catalog",entries:entries).valid)
        XCTAssertFalse(VoiceCatalog(revision:2,default_slot:2,mode:"catalog",entries:entries+[entries[0]]).valid)
        XCTAssertEqual(VoiceCatalog.configuredExtended(saved:[4:"exact",5:"unsupported"],hasFishKey:true,catalog:catalog),[4])
        XCTAssertEqual(VoiceCatalog.configuredExtended(saved:[4:"exact"],hasFishKey:false,catalog:catalog),[])
        XCTAssertEqual(VoiceCatalog.configuredExtended(saved:[4:"bad|id"],hasFishKey:true,catalog:catalog),[])
        let sample=VoiceSample(key:"",model:"m",voices:legacy,speed:1,volume:0,extraVoices:[4:"exact"])
        XCTAssertEqual(sample.voice(4),"exact")
        XCTAssertEqual(sample.voice(5),"")
        XCTAssertEqual(sample.voice(3),"old1")
        let data=try! JSONEncoder().encode(VoiceCatalog.Announcement(slots:[4]))
        let object=try! JSONSerialization.jsonObject(with:data) as! [String:Any]
        XCTAssertEqual(Set(object.keys),Set(["version","slots"]))
        XCTAssertEqual(object["slots"] as? [Int],[4])
    }
    @MainActor func testExtendedWithoutFishNeverUsesSystemVoice() async {
        let sample=VoiceSample(key:"",model:"s2.1-pro-free",voices:["","",""],speed:1,volume:0,extraVoices:[4:"example"])
        // This path must return before invoking NSSpeechSynthesizer; no sound or network.
        let ok=await AudioCoordinator.shared.speak(text:"fixture",slot:4,sample:sample)
        XCTAssertFalse(ok)
        XCTAssertEqual(AudioCoordinator.shared.engine,"指定音色不可用 · 未回退")
    }
    @MainActor func testActualStoreKeepsSlotFourAndNeverPlaysUnconfigured() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let suite="NotiVoice.test.catalog."+UUID().uuidString
        let defaults=UserDefaults(suiteName:suite)!
        defer{defaults.removePersistentDomain(forName:suite);try? FileManager.default.removeItem(at:root)}
        let cfg=URLSessionConfiguration.ephemeral;cfg.protocolClasses=[CatalogMockProtocol.self]
        let transport=URLSession(configuration:cfg);defer{transport.invalidateAndCancel()}
        let now=ISO8601DateFormatter().date(from:"2027-01-01T04:00:00Z")!
        func msg(_ seq:Int)->[String:Any]{["seq":seq,"id":"m\(seq)","text":"fiction \(seq)","created_at":"2027-01-01T03:59:00Z","voice_slot":4]}
        CatalogMockProtocol.reset([msg(1)])
        var played:[Int]=[]
        let store=VoiceStore(sandboxRoot:root,transport:transport,testSettings:defaults,testClock:{now},testAutomaticPlayer:{_,slot in played.append(slot);return true})
        store.enabled=true;store.scheduleOn=false
        let invite=try XCTUnwrap(ConnectionInvite(URL(string:"notivoice://connect?origin=https%3A%2F%2Fcatalog-fixture.invalid&ticket="+String(repeating:"x",count:32))!))
        let connected=await store.connect(invite);XCTAssertTrue(connected)
        await store.poll()
        for _ in 0..<100 {if store.history.count==1{break};try await Task.sleep(nanoseconds:10_000_000)}
        XCTAssertTrue(played.isEmpty)
        XCTAssertEqual(store.history.first?.voiceSlot,4)
        XCTAssertTrue(store.history.first?.result.contains("尚未配置")==true)
        XCTAssertEqual(store.defaultVoiceSlot,3)
        XCTAssertEqual(store.voiceSlots.last?.name,"fixture 4")
        XCTAssertEqual(CatalogMockProtocol.observed().first(where:{$0.0=="/api/notifications"})?.1,"1")
        // A local synthetic reference is kept only in this isolated preference scope.
        store.fishKey="fiction-local-only";store.extraVoiceRefs[4]="synthetic-voice-ref";store.save()
        CatalogMockProtocol.replace([msg(1),msg(2)])
        await store.poll()
        for _ in 0..<100 {if played.count==1{break};try await Task.sleep(nanoseconds:10_000_000)}
        XCTAssertEqual(played,[4])
        XCTAssertEqual(store.history.first?.voiceSlot,4)
        XCTAssertTrue(store.history.first?.result.hasPrefix("已播放")==true)
    }
}
