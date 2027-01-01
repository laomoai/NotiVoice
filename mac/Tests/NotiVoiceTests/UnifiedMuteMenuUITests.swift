import AppKit
import SwiftUI
import XCTest
@testable import NotiVoice
final class UnifiedMuteMenuUITests:XCTestCase {
    @MainActor func testRenderActualMenuLightDark() throws {
        _=NSApplication.shared
        let dir=URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let root=dir.appendingPathComponent("ui-fixture-"+UUID().uuidString)
        let store=VoiceStore(sandboxRoot:root)
        defer {try? FileManager.default.removeItem(at:root)}
        store.history=[
            HistoryItem(id:"fixture-1",text:"行情通知：以太坊小时结构仍偏弱，短线反弹。等待下一根五分钟K线确认，注意逆势风险。",timestamp:Date(),result:"已静音 · 未播报",voiceSlot:1),
            HistoryItem(id:"fixture-2",text:"测试提醒：今天为中国大陆法定假期，通知正常保存，静音结束不会补播。",timestamp:Date(),result:"已静音 · 未播报",voiceSlot:1)]
        let build:BuildVersion
        if let path=ProcessInfo.processInfo.environment["NV_CANDIDATE_BUNDLE"] {
            let bundle=try XCTUnwrap(Bundle(url:URL(fileURLWithPath:path)))
            let info=try XCTUnwrap(bundle.infoDictionary)
            build=BuildVersion(info:info)
            let versionFile=dir.appendingPathComponent("mac/NEXT_VERSION")
            let expected=try String(contentsOf:versionFile,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)
            XCTAssertEqual(build.version,expected)
            XCTAssertEqual(build.menuLabel,"V"+expected)
            XCTAssertEqual(info["CFBundleShortVersionString"] as? String,String(expected.split(separator:"-")[0]))
            XCTAssertEqual(info["CFBundleVersion"] as? String,build.build)
            XCTAssertTrue(build.stamp.contains("V"+expected+" · build "+build.build))
            XCTAssertNotEqual(build.build,"?")
        } else {build = .current}
        for (label,scheme) in [("light",ColorScheme.light),("dark",ColorScheme.dark)] {
            let view=NSHostingView(rootView:MenuPanel(store:store,buildVersion:build).environment(\.colorScheme,scheme))
            view.appearance=NSAppearance(named:label=="light" ? .aqua : .darkAqua)
            let fitted=view.fittingSize
            let size=NSSize(width:max(420,fitted.width),height:max(520,fitted.height))
            let window=NSWindow(contentRect:NSRect(origin:.zero,size:size),styleMask:.borderless,backing:.buffered,defer:false)
            window.isReleasedWhenClosed=false
            window.appearance=view.appearance
            window.contentView=view
            view.frame=NSRect(origin:.zero,size:size)
            view.layoutSubtreeIfNeeded()
            let bitmap=try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in:view.bounds))
            view.cacheDisplay(in:view.bounds,to:bitmap)
            let png=try XCTUnwrap(bitmap.representation(using:.png,properties:[:]))
            XCTAssertGreaterThan(png.count,1000)
            try png.write(to:dir.appendingPathComponent("menu-\(label).png"))
            let pixel=try XCTUnwrap(bitmap.colorAt(x:10,y:10))
            XCTAssertGreaterThan(pixel.alphaComponent,0.99)
            window.close()
        }
    }
}
